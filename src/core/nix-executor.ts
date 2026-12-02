// Safe Nix CLI wrapper with timeout, sandbox, structured output

import { spawn, SpawnOptions } from "child_process";
import { NixConfig, NixEvalOptions, NixBuildOptions, NixSearchOptions, NixOptionOptions, ToolResult, successResult, errorResult } from "./types.js";
import { NixError, NixTimeoutError, NixNotFoundError } from "./errors.js";
import { withSpan } from "./tracing.js";
import { toolDuration } from "./metrics.js";
import { getLogger } from "./logger.js";

const logger = getLogger();

export class NixExecutor {
  private config: NixConfig;

  constructor(config: NixConfig) {
    this.config = config;
  }

  private async runCommand(
    args: string[],
    options: SpawnOptions = {},
    timeoutMs: number = this.config.maxBuildTime
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    return withSpan("nix.cli", async (span) => {
      span.setAttribute("nix.args", args.join(" "));
      span.setAttribute("nix.timeout_ms", timeoutMs);

      const startTime = Date.now();
      const nixPath = this.config.nixBinary;

      // Verify nix exists
      try {
        await this.spawnAsync("which", [nixPath]);
      } catch {
        throw new NixNotFoundError(nixPath);
      }

      const child = spawn(nixPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          NIX_CONFIG: this.buildNixConfig(),
        },
        ...options,
      });

      let stdout = "";
      let stderr = "";

      child.stdout?.on("data", (data) => (stdout += data.toString()));
      child.stderr?.on("data", (data) => (stderr += data.toString()));

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new NixTimeoutError(args.join(" "), timeoutMs)), timeoutMs)
      );

      try {
        const exitCode = await Promise.race([
          this.waitForExit(child),
          timeoutPromise,
        ]);

        const duration = (Date.now() - startTime) / 1000;
        toolDuration.observe({ tool: args[0] }, duration);

        span.setAttribute("nix.exit_code", exitCode);
        span.setAttribute("nix.duration_ms", Date.now() - startTime);

        if (exitCode !== 0) {
          throw new NixError(
            `Nix command failed: ${args.join(" ")}`,
            "COMMAND_FAILED",
            stdout,
            stderr,
            exitCode
          );
        }

        return { stdout, stderr, exitCode };
      } catch (error) {
        if (error instanceof NixTimeoutError) {
          child.kill("SIGKILL");
          throw error;
        }
        throw error;
      }
    });
  }

  private waitForExit(child: ReturnType<typeof spawn>): Promise<number> {
    return new Promise((resolve, reject) => {
      child.on("exit", (code) => resolve(code ?? 1));
      child.on("error", reject);
    });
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
      const args = ["eval", "--json", "--impure", "--expr", options.expression, "--extra-experimental-features", "nix-command,flakes"];

      if (options.file) {
        args.push("--file", options.file);
      }
      if (options.args) {
        for (const [key, value] of Object.entries(options.args)) {
          args.push("--argstr", key, value);
        }
      }

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix eval failed");
        return errorResult(String(error));
      }
    });
  }

  async build(options: NixBuildOptions): Promise<ToolResult> {
    return withSpan("nix.build", async (_span) => {
      const args = ["build", "--json", "--extra-experimental-features", "nix-command,flakes"];

      if (options.outputs) {
        for (const output of options.outputs) {
          args.push("--outputs", output);
        }
      }
      if (options.noLink) args.push("--no-link");
      if (options.printOutPaths) args.push("--print-out-paths");

      args.push(options.path);

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix build failed");
        return errorResult(String(error));
      }
    });
  }

  async run(packagePath: string, args: string[] = [], options?: { cwd?: string }): Promise<ToolResult> {
    return withSpan("nix.run", async (_span) => {
      const nixArgs = ["run", packagePath, "--extra-experimental-features", "nix-command,flakes", "--", ...args];
      try {
        const { stdout } = await this.runCommand(nixArgs, options);
        return successResult(stdout);
      } catch (error) {
        logger.error({ error, args: nixArgs }, "nix run failed");
        return errorResult(String(error));
      }
    });
  }

  async search(options: NixSearchOptions): Promise<ToolResult> {
    return withSpan("nix.search", async (_span) => {
      const args = ["search", "--json", options.query, "--extra-experimental-features", "nix-command,flakes"];
      if (options.type) args.push("--type", options.type);
      if (options.limit) args.push("--limit", String(options.limit));

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix search failed");
        return errorResult(String(error));
      }
    });
  }

  async option(options: NixOptionOptions): Promise<ToolResult> {
    return withSpan("nix.option", async (_span) => {
      const args = ["nixos-option", "--json", options.pattern, "--extra-experimental-features", "nix-command,flakes"];
      if (options.exact) args.push("--exact");
      if (options.showType) args.push("--show-type");
      if (options.showDescription) args.push("--show-description");
      if (options.showDefault) args.push("--show-default");
      if (options.showExample) args.push("--show-example");

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix option failed");
        return errorResult(String(error));
      }
    });
  }

  async flakeInit(options: { template: string; targetDir: string; overwrite?: boolean }): Promise<ToolResult> {
    return withSpan("nix.flake.init", async (_span) => {
      const args = ["flake", "init", "-t", options.template, "--no-write-lock-file", "--extra-experimental-features", "nix-command,flakes"];
      if (options.overwrite) args.push("--force");

      try {
        const { stdout } = await this.runCommand(args, { cwd: options.targetDir });
        return successResult(stdout);
      } catch (error) {
        logger.error({ error, args }, "flake init failed");
        return errorResult(String(error));
      }
    });
  }

  async flakeShow(flake: string): Promise<ToolResult> {
    return withSpan("nix.flake.show", async (_span) => {
      const args = ["flake", "show", "--json", flake, "--extra-experimental-features", "nix-command,flakes"];
      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "flake show failed");
        return errorResult(String(error));
      }
    });
  }

  async flakeCheck(flake: string, allSystems = true): Promise<ToolResult> {
    return withSpan("nix.flake.check", async (_span) => {
      const args = ["flake", "check", "--json", "--extra-experimental-features", "nix-command,flakes"];
      if (allSystems) args.push("--all-systems");
      args.push(flake);

      try {
        const { stdout } = await this.runCommand(args, {}, 600000); // 10 min timeout
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "flake check failed");
        return errorResult(String(error));
      }
    });
  }

  async flakeUpdate(flake: string, inputs?: string[]): Promise<ToolResult> {
    return withSpan("nix.flake.update", async (_span) => {
      const args = ["flake", "update", "--json", "--extra-experimental-features", "nix-command,flakes"];
      if (inputs?.length) {
        for (const input of inputs) args.push("--input", input);
      }
      args.push(flake);

      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "flake update failed");
        return errorResult(String(error));
      }
    });
  }

  async doctor(): Promise<ToolResult> {
    return withSpan("nix.doctor", async (_span) => {
      const args = ["doctor", "--json", "--extra-experimental-features", "nix-command,flakes"];
      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix doctor failed");
        return errorResult(String(error));
      }
    });
  }

  async gc(): Promise<ToolResult> {
    return withSpan("nix.gc", async (_span) => {
      const args = ["store", "gc", "--json", "--extra-experimental-features", "nix-command,flakes"];
      try {
        const { stdout } = await this.runCommand(args);
        const data = JSON.parse(stdout);
        return successResult(data);
      } catch (error) {
        logger.error({ error, args }, "nix gc failed");
        return errorResult(String(error));
      }
    });
  }
}