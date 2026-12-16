import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../../src/core/nix-executor.js";

// The executor is exercised against shell-script stand-ins on PATH: no real
// nix, no real direnv, no module mocks.
describe("NixExecutor direnvExec", () => {
  let root: string | undefined;
  let binDir: string;
  let projectDir: string;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  async function setup(options: { direnv?: boolean; envrc?: boolean } = {}): Promise<void> {
    root = await mkdtemp(join(tmpdir(), "direnv-exec-"));
    binDir = join(root, "bin");
    projectDir = join(root, "project");
    await mkdir(binDir);
    await mkdir(projectDir);

    // `which` that only finds executables that really exist on PATH.
    await writeFile(join(binDir, "which"), '#!/bin/sh\ncommand -v "$1" >/dev/null 2>&1\n');
    await chmod(join(binDir, "which"), 0o755);
    await writeFile(join(binDir, "nix"), '#!/bin/sh\nprintf "nix:%s\\n" "$*"\n');
    await chmod(join(binDir, "nix"), 0o755);

    if (options.direnv !== false) {
      await writeFile(join(binDir, "direnv"), `#!/bin/sh
printf '%s\\n' "$@" > "${join(root, "direnv-args.txt")}"
printf 'direnv:%s\\n' "$*"
`);
      await chmod(join(binDir, "direnv"), 0o755);
    }
    if (options.envrc !== false) await writeFile(join(projectDir, ".envrc"), "use flake\n");
    vi.stubEnv("PATH", binDir);
  }

  function executor(direnvExec?: boolean): NixExecutor {
    return new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes"],
      sandbox: true,
      maxBuildTime: 5000,
      ...(direnvExec === undefined ? {} : { direnvExec }),
    });
  }

  it("wraps the command in `direnv exec <dir> <argv...>` when enabled and .envrc exists", async () => {
    await setup();
    const result = await executor(true).run("nixpkgs#hello", ["--version"], { cwd: projectDir });
    expect(result.success, result.success ? undefined : result.error).toBe(true);

    const argv = (await readFile(join(root!, "direnv-args.txt"), "utf8")).trim().split("\n");
    expect(argv.slice(0, 3)).toEqual(["exec", projectDir, "nix"]);
    expect(argv).toContain("run");
    expect(argv).toContain("nixpkgs#hello");
    expect(argv.slice(-2)).toEqual(["--", "--version"]);
  });

  it("keeps the default behavior: no direnv wrapper without the config option", async () => {
    await setup();
    const result = await executor().run("nixpkgs#hello", [], { cwd: projectDir });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toContain("nix:");
    await expect(readFile(join(root!, "direnv-args.txt"), "utf8")).rejects.toThrow();
  });

  it("does not wrap when the cwd has no .envrc", async () => {
    await setup({ envrc: false });
    const result = await executor(true).run("nixpkgs#hello", [], { cwd: projectDir });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toContain("nix:");
    await expect(readFile(join(root!, "direnv-args.txt"), "utf8")).rejects.toThrow();
  });

  it("fails with an actionable error when direnv is missing while enabled", async () => {
    await setup({ direnv: false });
    const result = await executor(true).run("nixpkgs#hello", [], { cwd: projectDir });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("direnv is required");
      expect(result.error).toContain("nix.direnvExec=false");
      expect(result.metadata).toMatchObject({ code: "DIRENV_NOT_FOUND" });
    }
  });
});