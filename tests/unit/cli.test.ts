import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { describeMcpStartupFailure, installShutdownHandlers, mcpLaunchHint, main, shutdownSkill } from "../../src/cli.js";
import { createLazyOpenCodeSkill } from "../../src/integrations/opencode/lazy-skill.js";
import { scheduler } from "../../src/updaters/scheduler.js";

let tempDir: string;
let configPath: string;

beforeEach(async () => {
  scheduler.clear();
  tempDir = await mkdtemp(join(tmpdir(), "cli-update-"));
  configPath = join(tempDir, "config.yaml");
  vi.stubEnv("NIX_SUPER_SKILL_CONFIG", configPath);
  vi.stubEnv("NIX_SUPER_SKILL_DATA_DIR", join(tempDir, "data"));
});

afterEach(async () => {
  scheduler.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

describe("update command", () => {
  it("lists registered jobs including configured source mining", async () => {
    await writeFile(configPath, `
updater:
  mining:
    nixpkgs:
      channel: nixos-unstable
      revision: rev1
`);
    const output: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      output.push(String(line));
    });

    await main(["update", "--list"]);

    expect(output.some((line) => line.startsWith("nixpkgs-mining\t"))).toBe(true);
    expect(output.some((line) => line.startsWith("embedding-rebuild\t"))).toBe(true);
    expect(output.some((line) => line.startsWith("nixpkgs-sync\t"))).toBe(false);
    expect(output.some((line) => line.startsWith("github-examples\t"))).toBe(false);
  });

  it("runs a configured mining job and reports unknown jobs", async () => {
    await writeFile(configPath, "");
    await expect(main(["update", "--job", "missing-job"])).rejects.toThrow("Updater job not found: missing-job");
  });

  it("rejects --list combined with --job", async () => {
    await writeFile(configPath, "");
    await expect(main(["update", "--list", "--job", "nixpkgs-mining"])).rejects.toThrow(
      "--list cannot be combined with --job"
    );
  });

  it("rejects --job without a value", async () => {
    await writeFile(configPath, "");
    await expect(main(["update", "--job"])).rejects.toThrow("--job requires a value");
  });

  it("documents the update command in help output", async () => {
    const output: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      output.push(String(line));
    });
    await main(["help"]);
    expect(output.join("\n")).toContain("update [--list] [--job N]");
  });
});

describe("MCP launcher diagnostics", () => {
  it("warns when the MCP server runs from an npx cache", () => {
    const hint = mcpLaunchHint("/home/user/.npm/_npx/abc/node_modules/nix-super-skill/dist/cli.js");
    expect(hint).toContain("npx cache");
    expect(hint).toContain("60 s");
    expect(hint).toContain("npm install -g nix-super-skill");
  });

  it("stays quiet for a stable install path", () => {
    expect(mcpLaunchHint("/usr/local/lib/node_modules/nix-super-skill/dist/cli.js")).toBeUndefined();
  });

  it("explains a permission failure with the resolved path, mode and remedy", async () => {
    const cliPath = join(tempDir, "cli.js");
    await writeFile(cliPath, "#!/usr/bin/env node\n");
    await chmod(cliPath, 0o644);
    const error = Object.assign(new Error("spawn EACCES"), { code: "EACCES" });
    const message = describeMcpStartupFailure(error, cliPath);
    expect(message).toContain(cliPath);
    expect(message).toContain("(mode 644)");
    expect(message).toContain("permission denied");
    expect(message).toContain("configuration and data directory");
    expect(message).toContain("chmod +x");
    expect(message).toContain("npm install -g nix-super-skill");
  });

  it("explains a missing file or binary", () => {
    const withCode = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
    expect(describeMcpStartupFailure(withCode, "/tmp/gone/cli.js")).toContain(
      "required file or binary is missing"
    );

    const wrapped = new Error("Unable to read configuration file x: ENOENT: no such file or directory, open 'x'");
    expect(describeMcpStartupFailure(wrapped, "/tmp/gone/cli.js")).toContain(
      "required file or binary is missing"
    );
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "classifies a real in-process permission failure (unreadable config)",
    async () => {
      const unreadable = join(tempDir, "unreadable.yaml");
      await writeFile(unreadable, "nix: {}\n");
      await chmod(unreadable, 0o000);
      vi.stubEnv("NIX_SUPER_SKILL_CONFIG", unreadable);

      // The MCP path builds the skill lazily, so a configuration failure is
      // surfaced by the first tool use instead of before the handshake (#184).
      const lazy = createLazyOpenCodeSkill();
      const error = await lazy.tools().then(
        () => undefined,
        (failure: unknown) => failure
      );
      await lazy.shutdown();
      expect(error).toBeInstanceOf(Error);
      const message = describeMcpStartupFailure(error, join(tempDir, "cli.js"));
      expect(message).toContain("permission denied");
      expect(message).toContain("configuration and data directory");
    }
  );
});

describe("signal handling", () => {
  it("runs one graceful shutdown for repeated signals and exits 0", async () => {
    const signals = new EventEmitter();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const shutdown = vi.fn(async () => {
      await gate;
    });
    const exit = vi.fn();

    installShutdownHandlers({ shutdown }, { exit, signals });

    signals.emit("SIGTERM");
    // The handler stays installed after the first signal: with process.once a
    // second signal would hit the default action and kill the process.
    expect(signals.listenerCount("SIGTERM")).toBe(1);
    signals.emit("SIGTERM");
    signals.emit("SIGINT");
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();

    release();
    await gate;
    await new Promise((resolve) => setImmediate(resolve));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("exits non-zero when the shutdown fails", async () => {
    const signals = new EventEmitter();
    const exit = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    installShutdownHandlers(
      {
        shutdown: async () => {
          throw new Error("database is locked");
        },
      },
      { exit, signals }
    );

    signals.emit("SIGTERM");
    await new Promise((resolve) => setImmediate(resolve));
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("database is locked"));
  });
});

describe("shutdown handling", () => {
  it("returns 0 after a successful shutdown", async () => {
    const skill = { shutdown: vi.fn().mockResolvedValue(undefined) };
    expect(await shutdownSkill(skill)).toBe(0);
    expect(skill.shutdown).toHaveBeenCalledTimes(1);
  });

  it("reports a failed shutdown and returns a non-zero exit code", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const code = await shutdownSkill({
      shutdown: async () => {
        throw new Error("database is locked");
      },
    });
    expect(code).toBe(1);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("database is locked"));
    expect(error).toHaveBeenCalledWith(expect.stringContaining("data directory"));
  });
});
