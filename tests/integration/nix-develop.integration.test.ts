import { afterAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { createNixDevelopTool } from "../../src/skills/nix-core/tools/nix-develop.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

function executor(): NixExecutor {
  return new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["flakes", "nix-command"],
    sandbox: true,
    maxBuildTime: 300000,
  });
}

describe("nix.develop integration", () => {
  const created: string[] = [];

  afterAll(async () => {
    await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function flakeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "nix-develop-it-"));
    created.push(dir);
    await writeFile(
      join(dir, "flake.nix"),
      `{
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }: {
    devShells.x86_64-linux.default = let
      pkgs = import nixpkgs { system = "x86_64-linux"; };
    in pkgs.mkShell { packages = [ pkgs.jq ]; };
  };
}
`
    );
    return dir;
  }

  it.skipIf(!nixAvailable)("runs a command inside a real devShell", async () => {
    const dir = await flakeDir();
    const result = await createNixDevelopTool(executor()).execute({
      flake: dir,
      command: ["jq", "--version"],
      timeoutMs: 300000,
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const data = result.data as { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean };
    expect(data.exitCode).toBe(0);
    expect(data.timedOut).toBe(false);
    expect(data.stdout).toMatch(/^jq-\d+\.\d+/);
  }, 320000);

  it.skipIf(!nixAvailable)("passes hostile tokens literally through a real devShell", async () => {
    const dir = await flakeDir();
    const marker = join(await mkdtemp(join(tmpdir(), "nix-develop-marker-")), "pwned");
    const token = `$(touch ${marker})`;
    const result = await createNixDevelopTool(executor()).execute({
      flake: dir,
      command: ["printf", "%s\\n", token],
      timeoutMs: 300000,
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const data = result.data as { exitCode: number | null; stdout: string };
    expect(data.exitCode).toBe(0);
    // printf receives the token as one argv element: a shell would have
    // expanded the substitution to "" and created the marker file.
    expect(data.stdout.trim()).toBe(token);
    expect(existsSync(marker)).toBe(false);
  }, 320000);

  it.skipIf(!nixAvailable)("runs a relative flake path from its parent directory", async () => {
    const parent = await mkdtemp(join(tmpdir(), "nix-develop-parent-"));
    created.push(parent);
    const project = join(parent, "proj");
    await mkdir(project);
    await writeFile(join(project, "flake.nix"), await readFile(join(await flakeDir(), "flake.nix")));

    const previousCwd = process.cwd();
    process.chdir(parent);
    try {
      const result = await createNixDevelopTool(executor()).execute({
        flake: "./proj",
        command: ["jq", "--version"],
        timeoutMs: 300000,
      });
      expect(result.success, result.success ? undefined : result.error).toBe(true);
      const data = result.data as { exitCode: number | null; stdout: string; stderr: string };
      expect(data.exitCode, data.stderr).toBe(0);
      expect(data.stdout).toMatch(/^jq-\d+\.\d+/);
    } finally {
      process.chdir(previousCwd);
    }
  }, 320000);

  it.skipIf(!nixAvailable)("returns the devShell exit code of a failing command", async () => {
    const dir = await flakeDir();
    const result = await createNixDevelopTool(executor()).execute({
      flake: dir,
      command: ["sh", "-c", "exit 7"],
      timeoutMs: 300000,
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect((result.data as { exitCode: number | null }).exitCode).toBe(7);
  }, 320000);
});
