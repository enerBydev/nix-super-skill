import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNixosHardwareTool } from "../../../src/skills/nix-nixos/tools/nixos-hardware.js";
import { createNixosOptionTool } from "../../../src/skills/nix-nixos/tools/nixos-option.js";
import { createNixosTestTool } from "../../../src/skills/nix-nixos/tools/nixos-test.js";

// Executes the tools through the real execFile path with shell-script stand-ins
// on PATH; covers failure branches that mocked execFile cannot reach.
describe("nix-nixos tools with real fake executables", () => {
  let workDirs: string[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(workDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    workDirs = [];
  });

  async function workspace(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "nixos-real-"));
    workDirs.push(dir);
    return dir;
  }

  async function installBinary(name: string, body: string): Promise<void> {
    const dir = await workspace();
    await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(dir, name), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env["PATH"] ?? ""}`);
  }

  it("returns an actionable error when neither nixos-option nor nix is on PATH", async () => {
    vi.stubEnv("PATH", "/nonexistent-bin");
    const result = await createNixosOptionTool().execute({ pattern: "services.nginx.enable" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("nixos-option is not installed");
      expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true, pattern: "services.nginx.enable" });
    }
  });

  it("returns the raw error message when hardware generation fails to spawn", async () => {
    vi.stubEnv("PATH", "/nonexistent-bin");
    const result = await createNixosHardwareTool().execute({ outputPath: "/tmp/never-written.nix" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("nixos-generate-config");
      expect(result.metadata).toEqual({ outputPath: "/tmp/never-written.nix" });
    }
  });

  it("still reports generated hardware content when the output path cannot be written", async () => {
    const dir = await workspace();
    const blocker = join(dir, "blocked");
    await writeFile(blocker, "not a directory");
    await installBinary("nixos-generate-config", 'echo "{ fileSystems.\"/\" = {}; }"');

    const result = await createNixosHardwareTool().execute({ outputPath: join(blocker, "hardware.nix") });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.content).toContain("fileSystems");
  });

  it("reports nixos-rebuild failures with their metadata", async () => {
    await installBinary("nixos-rebuild", "exit 137");
    const result = await createNixosTestTool().execute({ config: "/etc/nixos/configuration.nix", vm: true });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeTruthy();
      expect(result.metadata).toEqual({ config: "/etc/nixos/configuration.nix", vm: true });
    }
  });

  it("writes hardware configuration and returns it verbatim", async () => {
    const dir = await workspace();
    const outputPath = join(dir, "hardware-configuration.nix");
    await installBinary("nixos-generate-config", 'echo "{ boot.loader.systemd-boot.enable = true; }"');

    const result = await createNixosHardwareTool().execute({ outputPath });
    expect(result.success).toBe(true);
    expect(await readFile(outputPath, "utf8")).toContain("systemd-boot.enable");
  });
});
