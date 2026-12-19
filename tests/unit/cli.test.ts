import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeMcpStartupFailure, mcpLaunchHint, main } from "../../src/cli.js";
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
    expect(message).toContain("chmod +x");
    expect(message).toContain("npm install -g nix-super-skill");
  });
});
