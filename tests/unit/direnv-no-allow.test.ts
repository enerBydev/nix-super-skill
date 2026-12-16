import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { createDirenvGenerateTool, createDirenvStatusTool } from "../../src/skills/nix-devenv/tools/index.js";

// Invariant: no code path may run `direnv allow`. Allowing an .envrc executes
// it, so it stays an explicit user action. The fake direnv below records every
// invocation; a mutation that adds an allow call fails the per-path asserts.
describe("direnv allow is never invoked", () => {
  let root: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("status, generate and the executor (direnvExec on and off) never call allow", async () => {
    root = await mkdtemp(join(tmpdir(), "direnv-trust-"));
    const binDir = join(root, "bin");
    const projectDir = join(root, "project");
    const logPath = join(root, "direnv-invocations.log");
    await mkdir(binDir);
    await mkdir(projectDir);
    await writeFile(join(projectDir, ".envrc"), "use flake\n");

    await writeFile(join(binDir, "which"), '#!/bin/sh\ncommand -v "$1" >/dev/null 2>&1\n');
    await chmod(join(binDir, "which"), 0o755);
    await writeFile(join(binDir, "nix"), '#!/bin/sh\necho "nix-ok"\n');
    await chmod(join(binDir, "nix"), 0o755);
    await writeFile(join(binDir, "direnv"), `#!/bin/sh
printf '%s\\n' "$*" >> "${logPath}"
case "$1" in
  version) echo "2.34.0" ;;
  status)
    if [ "$2" = "--json" ]; then
      printf '{"state":{"foundRC":{"allowed":false}}}\\n'
    else
      echo "Found RC allowed false"
    fi ;;
  exec) echo "direnv-exec-ok" ;;
esac
`);
    await chmod(join(binDir, "direnv"), 0o755);
    vi.stubEnv("PATH", binDir);

    async function invocations(): Promise<string[]> {
      try {
        return (await readFile(logPath, "utf8")).split("\n").filter(Boolean);
      } catch {
        return [];
      }
    }

    /** Run one path and return only the direnv invocations it made. */
    async function during<T>(fn: () => Promise<T>): Promise<{ result: T; calls: string[] }> {
      const before = (await invocations()).length;
      const result = await fn();
      return { result, calls: (await invocations()).slice(before) };
    }

    const firstToken = (call: string): string => call.split(/\s+/)[0]!;

    const status = await during(() => createDirenvStatusTool().execute({ projectDir }));
    expect(status.calls.length).toBeGreaterThan(0);
    expect(status.calls.map(firstToken).every((token) => ["version", "status"].includes(token))).toBe(true);

    const preview = await during(() => createDirenvGenerateTool().execute({ projectDir }));
    expect(preview.calls).toEqual([]);

    const write = await during(() => createDirenvGenerateTool().execute({ projectDir, write: true, force: true }));
    expect(write.calls).toEqual([]);

    const wrapped = await during(() =>
      new NixExecutor({
        nixBinary: "nix",
        experimentalFeatures: ["flakes"],
        sandbox: true,
        maxBuildTime: 5000,
        direnvExec: true,
      }).run("nixpkgs#hello", [], { cwd: projectDir })
    );
    expect(wrapped.result.success, wrapped.result.success ? undefined : wrapped.result.error).toBe(true);
    expect(wrapped.calls.map(firstToken)).toEqual(["exec"]);

    const direct = await during(() =>
      new NixExecutor({
        nixBinary: "nix",
        experimentalFeatures: ["flakes"],
        sandbox: true,
        maxBuildTime: 5000,
      }).run("nixpkgs#hello", [], { cwd: projectDir })
    );
    expect(direct.result.success, direct.result.success ? undefined : direct.result.error).toBe(true);
    expect(direct.calls).toEqual([]);

    // Global backstop: even a call on an unexpected path is caught here.
    // Check the subcommand (first argv token), not the path arguments.
    expect((await invocations()).map(firstToken).filter((token) => token === "allow")).toEqual([]);
  });
});