// Nix CLI wrapper with timeout, output limits, and structured results

import { spawn, SpawnOptions } from "child_process";
import { mkdir } from "fs/promises";
import { existsSync } from "fs";
import { resolve } from "path";
import { NixConfig, NixEvalOptions, NixBuildOptions, NixSearchOptions, NixOptionOptions, ToolResult, successResult, errorResult } from "./types.js";
import { NixError, NixTimeoutError, NixNotFoundError } from "./errors.js";
import { withSpan } from "./tracing.js";
import { toolDuration } from "./metrics.js";
import { getLogger, truncateForLog } from "./logger.js";

const logger = getLogger();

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
      span.setAttribute("nix.command", this.commandName(args));
      span.setAttribute("nix.arg_count", args.length);
      span.setAttribute("nix.timeout_ms", timeoutMs);

      const startTime = Date.now();

      try {
        await this.spawnAsync("which", [binary]);
      } catch {
        throw new NixNotFoundError(binary);
      }

      const child = spawn(binary, args, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        env: {
          ...this.buildChildEnv(),
          NIX_CONFIG: this.buildNixConfig(),
        },
        ...options,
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
      const exitPromise = this.waitForClose(child);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          this.killProcess(child);
          reject(new NixTimeoutError(this.commandName(args), timeoutMs));
        }, timeoutMs);
      });

      try {
        const exitCode = await Promise.race([exitPromise, timeoutPromise]);

        const duration = (Date.now() - startTime) / 1000;
        toolDuration.observe({ tool: this.commandName(args) }, duration);
        span.setAttribute("nix.exit_code", exitCode);
        span.setAttribute("nix.duration_ms", Date.now() - startTime);

        if (outputExceeded) {
          throw new NixError("Nix command output exceeded 10 MiB", "OUTPUT_LIMIT", stdout, stderr);
        }
        if (exitCode !== 0) {
          throw new NixError(
            `Nix command failed: ${this.commandName(args)}`,
            "COMMAND_FAILED",
            stdout,
            stderr,
            exitCode
          );
        }

        return { stdout, stderr, exitCode };
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    });
  }

  private waitForClose(child: ReturnType<typeof spawn>): Promise<number> {
    return new Promise((resolve, reject) => {
      child.on("close", (code) => resolve(code ?? 1));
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

  private buildNixConfig(): string {
    const features = this.config.experimentalFeatures.join(" ");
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
        const { stdout } = await this.runCommand(args);
        return successResult(options.json === false ? stdout : JSON.parse(stdout));
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix eval failed");
        return this.toErrorResult(error);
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
      const args = [options.pattern];

      try {
        const { stdout } = await this.runCommand(args, {}, this.config.maxBuildTime, "nixos-option");
        return successResult(stdout.trim());
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix option failed");
        if (error instanceof NixNotFoundError) {
          return errorResult(
            `${error.message}; install it with: nix profile install nixpkgs#nixos-option`,
            { code: error.code, pattern: options.pattern }
          );
        }
        return this.toErrorResult(error);
      }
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
      const args = ["--extra-experimental-features", "nix-command", "doctor"];
      try {
        const { stdout, stderr } = await this.runCommand(args);
        const output = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
        return successResult(output);
      } catch (error) {
        logger.error({ error: this.errorForLog(error), command: this.commandName(args) }, "nix doctor failed");
        return this.toErrorResult(error);
      }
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