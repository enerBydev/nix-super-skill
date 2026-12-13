import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { createNixOptionTool } from "../../src/skills/nix-core/tools/nix-option.js";
import { createNixosOptionTool } from "../../src/skills/nix-nixos/tools/nixos-option.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

// A PATH with the real nix but no nixos-option: the fallback must carry the
// lookup on a stock machine. No network is required when the nixpkgs flake is
// already in the store.
async function nixOnlyPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nix-option-path-"));
  for (const binary of ["nix", "which", "sh", "bash", "env"]) {
    const resolved = spawnSync("sh", ["-c", `command -v ${binary}`], { encoding: "utf8" }).stdout.trim();
    if (resolved) await symlink(resolved, join(dir, binary));
  }
  return dir;
}

function executor(): NixExecutor {
  return new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["flakes", "nix-command"],
    sandbox: true,
    maxBuildTime: 60000,
  });
}

describe("nix.option integration", () => {
  let pathDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (pathDir) await rm(pathDir, { recursive: true, force: true });
    pathDir = undefined;
  });

  it.skipIf(!nixAvailable)("returns real option data without nixos-option on PATH", async () => {
    pathDir = await nixOnlyPath();
    vi.stubEnv("PATH", pathDir);

    const result = await createNixOptionTool(executor()).execute({ pattern: "services.postgresql.enable" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const data = result.data as { pattern: string; type: string; description: string; value: string };
    expect(data.pattern).toBe("services.postgresql.enable");
    expect(data.type).toBe("boolean");
    expect(data.description).toContain("PostgreSQL");
    expect(["true", "false"]).toContain(data.value);
    expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true });
  }, 320000);

  it.skipIf(!nixAvailable)("nix.nixos.option returns real option data through the same fallback", async () => {
    pathDir = await nixOnlyPath();
    vi.stubEnv("PATH", pathDir);

    const result = await createNixosOptionTool().execute({ pattern: "services.postgresql.enable" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const data = result.data as { description: string };
    expect(data.description).toContain("PostgreSQL");
    expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true });
  }, 320000);

  it.skipIf(!nixAvailable)("returns an actionable error for an unknown option", async () => {
    pathDir = await nixOnlyPath();
    vi.stubEnv("PATH", pathDir);

    const result = await createNixOptionTool(executor()).execute({ pattern: "services.postgresql.notAnOption" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("notAnOption");
      expect(result.error).toContain("nix profile install nixpkgs#nixos-option");
    }
  }, 320000);
});
