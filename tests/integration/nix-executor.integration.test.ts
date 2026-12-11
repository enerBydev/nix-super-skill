import { describe, it, expect, beforeEach } from "vitest";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { spawnSync } from "child_process";
import { existsSync } from "fs";
import { mkdtemp, readdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

describe("NixExecutor Integration", () => {
  let executor: NixExecutor;

  beforeEach(() => {
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 60000,
    });
  });

  it.skipIf(!nixAvailable)("should evaluate 1 + 1 successfully", async () => {
    const result = await executor.eval({ expression: "1 + 1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(2);
    }
  });

  it.skipIf(!nixAvailable)("should evaluate a simple attribute set", async () => {
    const result = await executor.eval({ expression: "{ x = 1; y = 2; }.x" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(1);
    }
  });

  it.skipIf(!nixAvailable)("should evaluate a file without an expression", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nix-eval-"));
    try {
      const file = join(dir, "value.nix");
      await writeFile(file, "{ x = 42; }");
      const result = await executor.eval({ file });
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ x: 42 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!nixAvailable)("should handle eval errors gracefully", async () => {
    const result = await executor.eval({ expression: "abort \"test error\"" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("evaluation aborted");
      expect(result.metadata).toMatchObject({ code: "COMMAND_FAILED", exitCode: 1 });
      expect(result.metadata?.["stderr"]).toContain("test error");
    }
  });

  it.skipIf(!nixAvailable)("should update and check a minimal flake", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nix-flake-"));
    try {
      await writeFile(join(dir, "flake.nix"), "{ outputs = { self }: {}; }");
      const update = await executor.flakeUpdate(dir);
      expect(update.success).toBe(true);
      const check = await executor.flakeCheck(dir, false);
      expect(check.success).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!nixAvailable)("does not write flake.lock from read-only flake commands", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nix-lock-"));
    const dep = await mkdtemp(join(tmpdir(), "nix-lock-dep-"));
    try {
      await writeFile(join(dep, "flake.nix"), "{ outputs = { self }: { value = 1; }; }");
      await writeFile(join(dir, "flake.nix"), `{
  inputs.dep.url = "path:${dep}";
  outputs = { self, dep }: { value = dep.value; };
}`);
      const show = await executor.flakeShow(dir);
      expect(show.success, show.success ? undefined : show.error).toBe(true);
      expect(await readdir(dir)).not.toContain("flake.lock");

      const check = await executor.flakeCheck(dir, false);
      expect(check.success, check.success ? undefined : check.error).toBe(true);
      expect(await readdir(dir)).not.toContain("flake.lock");
    } finally {
      await rm(dir, { recursive: true, force: true });
      await rm(dep, { recursive: true, force: true });
    }
  });

  it.skipIf(!nixAvailable)("should run Nix diagnostics without unsupported JSON flags", async () => {
    const result = await executor.doctor();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toContain("Running checks");
    }
  });

  it.skipIf(!nixAvailable)("should build with printOutPaths and leave no result symlink", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nix-build-"));
    const system = process.platform === "darwin"
      ? (process.arch === "arm64" ? "aarch64-darwin" : "x86_64-darwin")
      : (process.arch === "arm64" ? "aarch64-linux" : "x86_64-linux");
    try {
      await writeFile(join(dir, "flake.nix"), `{
  outputs = { self }: {
    packages.${system}.default = derivation {
      name = "probe";
      system = "${system}";
      builder = "/bin/sh";
      args = [ "-c" "echo hi > $out" ];
    };
  };
}`);
      const hadResult = existsSync(join(process.cwd(), "result"));
      const result = await executor.build({ path: dir, printOutPaths: true });
      expect(result.success, result.success ? undefined : result.error).toBe(true);
      if (result.success) {
        expect(Array.isArray(result.data)).toBe(true);
        expect((result.data as string[])[0]).toMatch(/^\/nix\/store\//);
      }
      if (!hadResult) expect(existsSync(join(process.cwd(), "result"))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("should return structured error for unknown command", async () => {
    const badExecutor = new NixExecutor({
      nixBinary: "nix-nonexistent",
      experimentalFeatures: [],
      sandbox: false,
      maxBuildTime: 10000,
    });
    const result = await badExecutor.doctor();
    expect(result.success).toBe(false);
  });
});