// Nix CLI wrapper with timeout, output limits, and structured results

import { spawn, SpawnOptions } from "child_process";
import { mkdir } from "fs/promises";
import { existsSync, statSync } from "fs";
import { join, resolve } from "path";
import {
  NixConfig, NixEvalOptions, NixBuildOptions, NixDevelopOptions, NixSearchOptions, NixOptionOptions,
  ToolResult, successResult, errorResult,
} from "./types.js";
import { NixError, NixTimeoutError, NixNotFoundError } from "./errors.js";
import { lookupNixosOption } from "./nix-option.js";
import { withSpan } from "./tracing.js";
import { toolDuration } from "./metrics.js";
import { getLogger, truncateForLog } from "./logger.js";

const logger = getLogger();

const DEFAULT_DEVELOP_TIMEOUT_MS = 600000;
const MAX_DEVELOP_TIMEOUT_MS = 3600000;

// nix.eval accepts a per-call timeout; the default stays nix.maxBuildTime so
// existing configuration keeps working.
const MIN_EVAL_TIMEOUT_MS = 1000;
const MAX_EVAL_TIMEOUT_MS = 3600000;

/** Raw outcome of one child process, before it is turned into a ToolResult. */
interface CommandOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  outputExceeded: boolean;
  durationMs: number;
}

const CHILD_ENV_ALLOWLIST = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TZ",
  "TMPDIR", "TMP", "TEMP", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "NIX_PATH", "NIX_REMOTE", "NIX_CONF_DIR", "NIX_CONFIG_HOME", "NIXPKGS_ALLOW_UNFREE",
  "SSL_CERT_FILE", "SSL_CERT_DIR", "SSH_AUTH_SOCK",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
];

function redact(value?: string): string | undefined {
  if (!value) return value;
  return value
    .replace(/npm_[A-Za-z0-9]+|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|AKIA[0-9A-Z]{16}/g, "<redacted>")
    .replace(/(Bearer\s+)[^\s]+/gi, "$1<redacted>")
    .replace(/((?:token|password|secret|passwd|api[_-]?key)\s*[=:]\s*)([^\s"']+)/gi, "$1<redacted>")
    .replace(/\/home\/[^\s/]+/g, "~");
}

export class NixExecutor {
  private config: NixConfig;

  constructor(config: NixConfig) {
    this.config = config;
  }

  private async runCommand(
    args: string[],
    options: SpawnOptions = {},
    timeoutMs: number = this.config.maxBuildTime,
    binary: string = this.config.nixBinary
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return withSpan("nix.cli", async (span) => {
      const outcome = await this.executeCommand(args, { options, timeoutMs, binary, span });
      if (outcome.timedOut) {
        throw new NixTimeoutError(this.commandName(args), timeoutMs);
      }
      if (outcome.outputExceeded) {
        throw new NixError("Nix command output exceeded 10 MiB", "OUTPUT_LIMIT", outcome.stdout, outcome.stderr);
      }
      if (outcome.exitCode !== 0) {
        throw new NixError(
          `Nix command failed: ${this.commandName(args)}`,
          "COMMAND_FAILED",
          outcome.stdout,
          outcome.stderr,
          outcome.exitCode ?? 1
        );
      }
      return { stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.exitCode ?? 0 };
    });
  }

  // Runs one child process with a timeout, output cap, and no TTY. Arguments are
  // always an argv array: nothing here goes through a shell, so a token such as
  // `$(rm -rf /)` reaches the child literally. The raw outcome (including a
  // timeout with partial output) is returned so callers can shape it.
  private async executeCommand(
    args: string[],
    options: {
      options?: SpawnOptions;
      timeoutMs: number;
      binary?: string;
      /** Pass the configured sandbox setting; restricted settings are ignored for untrusted users. */
      includeSandbox?: boolean;
      span?: { setAttribute: (name: string, value: string | number) => void };
    }
  ): Promise<CommandOutcome> {
    const timeoutMs = options.timeoutMs;
    const binary = options.binary ?? this.config.nixBinary;
    const span = options.span;
    const startTime = Date.now();

    span?.setAttribute("nix.command", binary === this.config.nixBinary ? this.commandName(args) : binary);
    span?.setAttribute("nix.arg_count", args.length);
    span?.setAttribute("nix.timeout_ms", timeoutMs);

    try {
      await this.spawnAsync("which", [binary]);
    } catch {
      throw new NixNotFoundError(binary);
    }

    // Opt-in: when the command's cwd has an .envrc, load it through
    // `direnv exec <dir> <argv...>`. Still an argv array, never a shell.
    // The default (direnvExec unset/false) spawns the binary unchanged.
    const cwdOption = options.options?.cwd;
    const commandCwd = typeof cwdOption === "string" ? cwdOption : process.cwd();
    // direnv resolves its DIR argument against the child cwd, so a relative
    // cwd would make it look for <cwd>/<cwd>. Pass an absolute DIR and leave
    // the original cwd option untouched for the spawned child.
    const envrcDir = this.config.direnvExec && existsSync(join(commandCwd, ".envrc"))
      ? resolve(commandCwd)
      : undefined;
    if (envrcDir) {
      span?.setAttribute("nix.direnv_exec", 1);
      try {
        await this.spawnAsync("which", ["direnv"]);
      } catch {
        throw new NixError(
          `direnv is required because nix.direnvExec is enabled and ${join(envrcDir, ".envrc")} exists; install direnv (https://direnv.net) or set nix.direnvExec=false`,
          "DIRENV_NOT_FOUND"
        );
      }
    }

    const child = spawn(envrcDir ? "direnv" : binary, envrcDir ? ["exec", envrcDir, binary, ...args] : args, {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      env: {
        ...this.buildChildEnv(),
        NIX_CONFIG: this.buildNixConfig(options.includeSandbox ?? true),
        // No interactive shell, ever: `nix develop` must not block on prompts.
        GIT_TERMINAL_PROMPT: "0",
        NIX_NO_INTERACTIVE: "1",
      },
      ...options.options,
    });

    const maxOutputBytes = 10 * 1024 * 1024;
    let stdout = "";
    let stderr = "";
    let outputExceeded = false;
    const appendOutput = (current: string, data: unknown): string => {
      if (outputExceeded) return current;
      const next = current + String(data);
      if (Buffer.byteLength(next) > maxOutputBytes) {
        outputExceeded = true;
        this.killProcess(child);
        return current;
      }
      return next;
    };
    child.stdout?.on("data", (data) => { stdout = appendOutput(stdout, data); });
    child.stderr?.on("data", (data) => { stderr = appendOutput(stderr, data); });

    let timeout: NodeJS.Timeout | undefined;
    let timedOut = false;
    const exit = this.waitForExit(child);
    const timeoutPromise = new Promise<"timeout">((resolveTimeout) => {
      timeout = setTimeout(() => {
        timedOut = true;
        this.killProcess(child);
        resolveTimeout("timeout");
      }, timeoutMs);
    });

    try {
      const result = await Promise.race([exit, timeoutPromise]);
      const durationMs = Date.now() - startTime;
      toolDuration.observe({ tool: this.commandName(args) }, durationMs / 1000);

      if (timedOut) {
        // Give the killed process a moment to flush final output, but never
        // wait on it: a process ignoring SIGKILL would hang the tool.
        await Promise.race([exit, new Promise((resolveWait) => setTimeout(resolveWait, 250))]);
        span?.setAttribute("nix.exit_code", -1);
        span?.setAttribute("nix.duration_ms", durationMs);
        return { stdout, stderr, exitCode: null, signal: null, timedOut: true, outputExceeded, durationMs };
      }

      const { exitCode, signal } = result as { exitCode: number | null; signal: NodeJS.Signals | null };
      span?.setAttribute("nix.exit_code", exitCode ?? -1);
      span?.setAttribute("nix.duration_ms", durationMs);
      return { stdout, stderr, exitCode, signal, timedOut: false, outputExceeded, durationMs };
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  private waitForExit(
    child: ReturnType<typeof spawn>
  ): Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }> {
    return new Promise((resolve, reject) => {
      child.on("close", (code, signal) => resolve({ exitCode: code, signal }));
      child.on("error", reject);
    });
  }

  private killProcess(child: ReturnType<typeof spawn>): void {
    try {
      if (process.platform !== "win32" && child.pid !== undefined) {
        process.kill(-child.pid, "SIGKILL");
      } else {
        child.kill("SIGKILL");
      }
    } catch {
      // The process may already have exited.
    }
  }

  private toErrorResult(error: unknown): ToolResult {
    const metadataCap = 4096;
    const messageCap = 1024;
    if (!(error instanceof NixError)) {
      return errorResult(truncateForLog(redact(String(error)), metadataCap) ?? "Unknown error");
    }
    const truncate = (value?: string): string | undefined => truncateForLog(redact(value), metadataCap);
    const stderr = truncateForLog(redact(error.stderr)?.trim(), messageCap);
    const message = truncateForLog(redact(error.message), messageCap) ?? "Nix command failed";
    return errorResult(stderr ? `${message}\n${stderr}` : message, {
      code: error.code,
      exitCode: error.exitCode,
      stdout: truncate(error.stdout),
      stderr: truncate(error.stderr),
    });
  }

  private commandName(args: string[]): string {
    const commands = ["eval", "build", "run", "search", "flake", "doctor", "store", "config", "nixos-option"];
    const index = args.findIndex((arg) => commands.includes(arg));
    if (index < 0) return "nix";
    if (args[index] === "flake" || args[index] === "store" || args[index] === "config") {
      return `${args[index]} ${args[index + 1] ?? ""}`.trim();
    }
    return args[index]!;
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const name of CHILD_ENV_ALLOWLIST) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
    return env;
  }

  private errorForLog(error: unknown): unknown {
    if (!(error instanceof NixError)) return truncateForLog(redact(String(error)));
    // Never log the full child output: a single runaway command can produce
    // megabytes of stdout/stderr, and that would flood the log channel.
    return {
      name: error.name,
      code: error.code,
      message: truncateForLog(redact(error.message)),
      stdout: truncateForLog(redact(error.stdout)),
      stderr: truncateForLog(redact(error.stderr)),
      exitCode: error.exitCode,
    };
  }

  // Nixpkgs reports options it removed when a whole subtree is forced. That is
  // an option error, not a failure of the repository under evaluation, so point
  // at the specific option instead of returning only the raw trace. A plain
  // undefined option is explained too, but never labeled as removed.
  private removedOptionContext(error: unknown): { option: string; hint: string; text: string } | undefined {
    const text = error instanceof NixError ? `${error.message}\n${error.stderr ?? ""}` : String(error);
    // Best-effort over the nixpkgs wordings known today; an unknown wording
    // falls through to the raw trace.
    // The capture excludes whitespace so the nixpkgs throw source echoed in a
    // traceback (`The option ${showOption optionName}' ...`) is not mistaken
    // for a real option path.
    const match = /The option [`']([^`'\s]+)[`'] (can no longer be used|has been removed|is no longer available|does not exist)/i.exec(text);
    if (!match?.[1]) return undefined;
    // The option path comes from nixpkgs output; bound it before echoing it.
    const option = match[1].slice(0, 200);
    const removed = !/^does not exist$/i.test(match[2]!);
    return {
      option,
      hint: removed ? "REMOVED_OPTION" : "UNDEFINED_OPTION",
      text:
        `nixpkgs reports that the option '${option}' ${match[2]}. This is a nixpkgs option error, not a failure ` +
        "of the repository being evaluated: evaluating a whole subtree forces every option in it, including " +
        `removed or undefined ones. Query the option directly with nix.option { pattern = "${option}" } or evaluate a ` +
        "narrower attribute path instead of the full subtree.",
    };
  }

  private buildNixConfig(includeSandbox = true): string {
    const features = this.config.experimentalFeatures.join(" ");
    if (!includeSandbox) return `experimental-features = ${features}`;
    const sandbox = this.config.sandbox ? "true" : "false";
    return `experimental-features = ${features}\nsandbox = ${sandbox}`;
  }

  private async spawnAsync(command: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args);
      child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${command} failed`))));
      child.on("error", reject);
    });
  }

  // Public API methods

  async eval(options: NixEvalOptions): Promise<ToolResult> {
    return withSpan("nix.eval", async (_span) => {
      const hasExpression = options.expression !== undefined;
      if (hasExpression === (options.file !== undefined)) {
        return errorResult("Exactly one of expression or file must be provided");
      }

      const timeoutMs = options.timeoutMs;
      if (
        timeoutMs !== undefined &&
        (!Number.isInteger(timeoutMs) || timeoutMs < MIN_EVAL_TIMEOUT_MS || timeoutMs > MAX_EVAL_TIMEOUT_MS)
      ) {
        return errorResult(
          `timeoutMs must be an integer between ${MIN_EVAL_TIMEOUT_MS} and ${MAX_EVAL_TIMEOUT_MS} (received ${String(timeoutMs)})`,
          { code: "INVALID_ARGUMENTS", parameter: "timeoutMs", min: MIN_EVAL_TIMEOUT_MS, max: MAX_EVAL_TIMEOUT_MS }
        );
      }
      const effectiveTimeoutMs = timeoutMs ?? this.config.maxBuildTime;

      const args = ["--extra-experimental-features", "nix-command", "eval", "--no-write-lock-file"];
      if (options.json !== false) args.push("--json");
      if (options.strict === false) args.push("--impure");
      if (hasExpression) {
        args.push("--expr", options.expression!);
      } else {
        args.push("--file", options.file!);
      }
      if (options.args) {
        for (const [key, value] of Object.entries(options.args)) {
          args.push("--argstr", key, value);
        }
      }

      try {
        const { stdout } = await this.runCommand(args, {}, effectiveTimeoutMs);
        return successResult(options.json === false ? stdout : JSON.parse(stdout));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix eval failed");
        if (error instanceof NixTimeoutError) {
          return errorResult(
            `nix eval timed out after ${effectiveTimeoutMs}ms. Raise the nix.eval timeoutMs parameter (max ${MAX_EVAL_TIMEOUT_MS}ms) or nix.maxBuildTime (currently ${this.config.maxBuildTime}ms), and raise the MCP client's request timeout to match.`,
            { code: "TIMEOUT", parameter: "timeoutMs", timeoutMs: effectiveTimeoutMs, maxTimeoutMs: MAX_EVAL_TIMEOUT_MS }
          );
        }
        const result = this.toErrorResult(error);
        const removedOption = this.removedOptionContext(error);
        if (!removedOption) return result;
        return errorResult(`${result.error}\n${removedOption.text}`, {
          ...result.metadata,
          hint: removedOption.hint,
          option: removedOption.option,
        });
      }
    });
  }

  async build(options: NixBuildOptions): Promise<ToolResult> {
    return withSpan("nix.build", async (_span) => {
      const args = ["build", "--extra-experimental-features", "nix-command"];

      // The server has no user-facing cwd, so a `result` symlink would only
      // pollute the process working directory. Always build without a link and
      // return the store paths instead.
      args.push("--no-link");
      if (options.printOutPaths) args.push("--print-out-paths");
      else args.push("--json");

      const installable = options.path.startsWith("path:")
        ? options.path
        : options.path.startsWith(".") || options.path.startsWith("/") || existsSync(options.path)
          ? `path:${resolve(options.path)}`
          : options.path;
      if (options.outputs?.length) {
        for (const output of options.outputs) {
          args.push(`${installable}^${output}`);
        }
      } else {
        args.push(installable);
      }

      try {
        const { stdout } = await this.runCommand(args);
        if (options.printOutPaths) {
          return successResult(stdout.split("\n").map((line) => line.trim()).filter(Boolean));
        }
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix build failed");
        return this.toErrorResult(error);
      }
    });
  }

  async run(packagePath: string, args: string[] = [], options?: { cwd?: string }): Promise<ToolResult> {
    return withSpan("nix.run", async (_span) => {
      const nixArgs = ["--extra-experimental-features", "nix-command", "run", packagePath, "--", ...args];
      try {
        const { stdout } = await this.runCommand(nixArgs, options);
        return successResult(stdout);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(nixArgs) }, "nix run failed");
        return this.toErrorResult(error);
      }
    });
  }

  async develop(options: NixDevelopOptions): Promise<ToolResult> {
    return withSpan("nix.develop", async (_span) => {
      const flake = options.flake?.trim();
      if (!flake) {
        return errorResult("flake must be a non-empty flake reference or path");
      }
      const command = options.command;
      if (!Array.isArray(command) || command.length === 0) {
        return errorResult("command must contain at least one argv token");
      }
      const emptyToken = command.findIndex((token) => typeof token !== "string" || token.length === 0);
      if (emptyToken >= 0) {
        return errorResult(`command[${emptyToken}] must be a non-empty string`);
      }
      const timeoutMs = options.timeoutMs ?? DEFAULT_DEVELOP_TIMEOUT_MS;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_DEVELOP_TIMEOUT_MS) {
        return errorResult(`timeoutMs must be an integer between 1000 and ${MAX_DEVELOP_TIMEOUT_MS}`);
      }

      // A local flake reference ("." , "/tmp/proj", "./proj#devShell") that
      // resolves to a directory runs with that directory as cwd, so relative
      // imports inside the flake work. Remote references (github:user/repo) and
      // registry names (nixpkgs) inherit the workspace cwd.
      const localPath = flake.split("#")[0]!;
      const fragment = flake.slice(localPath.length);
      const pathLike = localPath === "" || localPath.startsWith(".") || localPath.startsWith("/");
      let cwd: string | undefined;
      if (localPath !== "") {
        const candidate = resolve(localPath);
        if (pathLike && !existsSync(candidate)) {
          return errorResult(`Flake path does not exist: ${localPath}`, { code: "FLAKE_NOT_FOUND", path: localPath });
        }
        if (existsSync(candidate) && statSync(candidate).isDirectory()) cwd = candidate;
      }
      // The cwd is the resolved directory, so nix must receive that same
      // absolute path: a relative "./proj" would be resolved a second time
      // against the new cwd (proj/proj). Non-path references stay untouched.
      const flakeArg = cwd ? `${cwd}${fragment}` : flake;

      // argv only: "--command" takes the remaining tokens verbatim, so no
      // token is ever shell-interpreted.
      const args = ["--extra-experimental-features", "nix-command flakes", "develop", flakeArg];
      if (options.system !== undefined) args.push("--system", options.system);
      args.push("--command", ...command);

      try {
        const outcome = await this.executeCommand(args, {
          options: cwd ? { cwd } : {},
          timeoutMs,
          span: _span,
        });
        const data = {
          exitCode: outcome.exitCode,
          stdout: outcome.stdout,
          stderr: outcome.stderr,
          ...(outcome.signal ? { signal: outcome.signal } : {}),
          timedOut: outcome.timedOut,
          durationMs: outcome.durationMs,
        };
        if (outcome.timedOut) {
          logger.warn({ command: this.commandName(args), timeoutMs }, "nix develop timed out");
          return successResult(data);
        }
        if (outcome.outputExceeded) {
          return errorResult("nix develop output exceeded 10 MiB", {
            code: "OUTPUT_LIMIT",
            ...data,
          });
        }
        return successResult(data);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix develop failed");
        if (error instanceof NixNotFoundError) {
          return errorResult(
            `${error.message}; install Nix from https://nixos.org/download or set nix.nixBinary / NIX_SUPER_SKILL_NIX_BINARY`,
            { code: error.code }
          );
        }
        return this.toErrorResult(error);
      }
    });
  }

  async search(options: NixSearchOptions): Promise<ToolResult> {
    return withSpan("nix.search", async (_span) => {
      if (options.type && options.type !== "packages") {
        return errorResult(`Unsupported search type: ${options.type}`);
      }
      const args = [
        "--extra-experimental-features", "nix-command flakes",
        "search", "--json", "nixpkgs", options.query,
      ];

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout) as Record<string, unknown>;
        const entries = Object.entries(data);
        return successResult(Object.fromEntries(entries.slice(0, options.limit ?? entries.length)));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix search failed");
        return this.toErrorResult(error);
      }
    });
  }

  async option(options: NixOptionOptions): Promise<ToolResult> {
    return withSpan("nix.option", async (_span) => {
      if (options.showType || options.showDescription || options.showDefault || options.showExample) {
        return errorResult("nixos-option always prints type, description, default and example together; selective display flags are not supported (set them to false)");
      }
      // nixos-option is not part of Nix; lookupNixosOption uses it when present
      // and otherwise evaluates nixpkgs locally, reporting the backend.
      return lookupNixosOption({
        pattern: options.pattern,
        nixBinary: this.config.nixBinary,
        nixpkgsPath: this.config.nixpkgsPath || undefined,
        directTimeoutMs: this.config.maxBuildTime,
      });
    });
  }

  async flakeInit(options: { template: string; targetDir: string; overwrite?: boolean }): Promise<ToolResult> {
    return withSpan("nix.flake.init", async (_span) => {
      if (options.overwrite) {
        return errorResult("overwrite is not supported; choose an empty target directory");
      }
      const args = ["--extra-experimental-features", "nix-command flakes", "flake", "init", "-t", options.template];

      try {
        await mkdir(options.targetDir, { recursive: true });
        const { stdout } = await this.runCommand(args, { cwd: options.targetDir });
        return successResult(stdout);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "flake init failed");
        return this.toErrorResult(error);
      }
    });
  }

  async flakeShow(flake: string): Promise<ToolResult> {
    return withSpan("nix.flake.show", async (_span) => {
      const args = ["--extra-experimental-features", "nix-command flakes", "flake", "show", "--json", "--no-write-lock-file", flake];
      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "flake show failed");
        return this.toErrorResult(error);
      }
    });
  }

  async flakeCheck(flake: string, allSystems = true): Promise<ToolResult> {
    return withSpan("nix.flake.check", async (_span) => {
      const args = ["--extra-experimental-features", "nix-command flakes", "flake", "check", "--no-write-lock-file"];
      if (allSystems) args.push("--all-systems");
      args.push(flake);

      try {
        const { stdout, stderr } = await this.runCommand(args, {}, 600000); // 10 min timeout
        return successResult([stdout.trim(), stderr.trim()].filter(Boolean).join("\n"));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "flake check failed");
        return this.toErrorResult(error);
      }
    });
  }

  async flakeUpdate(flake: string, inputs?: string[]): Promise<ToolResult> {
    return withSpan("nix.flake.update", async (_span) => {
      const args = ["--extra-experimental-features", "nix-command flakes", "flake", "update"];
      if (inputs?.length) args.push(...inputs);
      args.push("--flake", flake);

      try {
        const { stdout, stderr } = await this.runCommand(args);
        return successResult([stdout.trim(), stderr.trim()].filter(Boolean).join("\n"));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "flake update failed");
        return this.toErrorResult(error);
      }
    });
  }

  async doctor(): Promise<ToolResult> {
    return withSpan("nix.doctor", async (_span) => {
      const timeoutMs = this.config.maxBuildTime;
      // `nix doctor` is a deprecated alias for `nix config check` (Nix 2.35).
      // The sandbox setting is restricted for untrusted users: Nix ignores it
      // with a warning, so it is omitted here and the check itself reports the
      // trust status.
      const run = (command: string[]): Promise<CommandOutcome> =>
        this.executeCommand(command, { timeoutMs, includeSandbox: false, span: _span });

      let outcome: CommandOutcome;
      try {
        outcome = await run(["--extra-experimental-features", "nix-command", "config", "check"]);
        if (
          outcome.exitCode !== 0 &&
          /(unknown|unrecognized|unrecognised).*command|not a recognised command|is not a nix command/i.test(outcome.stderr)
        ) {
          outcome = await run(["--extra-experimental-features", "nix-command", "doctor"]);
        }
      } catch (error) {
        logger.error({ error: this.errorForLog(error) }, "nix doctor failed");
        return this.toErrorResult(error);
      }

      const output = [outcome.stdout.trim(), outcome.stderr.trim()].filter(Boolean).join("\n");
      if (outcome.timedOut) {
        logger.warn({ timeoutMs }, "nix doctor timed out");
        return errorResult(new NixTimeoutError("config check", timeoutMs).message, { code: "TIMEOUT" });
      }
      if (outcome.outputExceeded) {
        return errorResult("Nix diagnostics output exceeded 10 MiB", { code: "OUTPUT_LIMIT" });
      }
      if (outcome.exitCode !== 0) {
        return this.toErrorResult(
          new NixError("Nix command failed: config check", "COMMAND_FAILED", outcome.stdout, outcome.stderr, outcome.exitCode ?? 1)
        );
      }
      return successResult(output);
    });
  }

  async gc(): Promise<ToolResult> {
    return withSpan("nix.gc", async (_span) => {
      const args = ["--extra-experimental-features", "nix-command", "store", "gc"];
      try {
        const { stdout, stderr } = await this.runCommand(args);
        return successResult([stdout.trim(), stderr.trim()].filter(Boolean).join("\n"));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix gc failed");
        return this.toErrorResult(error);
      }
    });
  }
}