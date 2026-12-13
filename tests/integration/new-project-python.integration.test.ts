import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { createNixBuildTool } from "../../src/skills/nix-core/tools/nix-build.js";
import { createFlakeInitTool } from "../../src/skills/nix-flakes/tools/flake-init.js";
import { createDevenvGenerateTool } from "../../src/skills/nix-devenv/tools/devenv-generate.js";
import { createDevenvValidateTool } from "../../src/skills/nix-devenv/tools/devenv-validate.js";

// Real Nix, real templates, real builds. Skipped cleanly when the Nix binary
// is unavailable so the suite still runs on hosts without Nix.
const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;
const pipelinesDir = new URL("../../src/pipelines/", import.meta.url).pathname;

function executor(): NixExecutor {
  return new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["flakes", "nix-command"],
    sandbox: true,
    maxBuildTime: 900000,
  });
}

function nix(args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  return spawnSync("nix", args, { cwd, env, encoding: "utf8", timeout: 900000, maxBuffer: 64 * 1024 * 1024 });
}

describe("new-project pipeline for Python with real Nix", () => {
  let workDir: string;
  let homeBefore: Set<string>;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "new-project-python-"));
    homeBefore = new Set(await readdir(homedir()).catch(() => []));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true });
  });

  it.skipIf(!nixAvailable)("builds the generated Python project and writes nothing to HOME", async () => {
    const target = join(workDir, "demo-python");
    const nixExecutor = executor();
    const engine = new PipelineEngine(pipelinesDir, [
      createFlakeInitTool(nixExecutor),
      createDevenvGenerateTool(),
      createDevenvValidateTool(nixExecutor),
      createNixBuildTool(nixExecutor),
    ]);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "demo-python", projectDir: target },
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      expect(result.data.outputs.projectDir).toBe(target);
      expect(result.data.steps.map((step) => step.id)).toEqual([
        "init_flake", "generate_devenv", "validate", "first_build",
      ]);
      expect(result.data.steps.every((step) => step.success)).toBe(true);
    }

    const check = nix(["flake", "check", "--no-build"], target);
    expect(check.status, check.stderr).toBe(0);

    const devShell = nix(["build", ".#devShells.x86_64-linux.default", "--no-link"], target);
    expect(devShell.status, devShell.stderr).toBe(0);

    const homeAfter = new Set(await readdir(homedir()).catch(() => []));
    const created = [...homeAfter].filter((entry) => !homeBefore.has(entry));
    expect(created).toEqual([]);
  }, 1200000);

  // Regression for the CI failure where the local store already had devenv's
  // fixed-output source but a clean runner did not: `nix flake check --no-build`
  // on the generated project must pass in a store that has never built devenv.
  it.skipIf(!nixAvailable)("passes nix flake check --no-build in a pristine store", async () => {
    const target = join(workDir, "pristine-python");
    const engine = new PipelineEngine(pipelinesDir, [
      createFlakeInitTool(executor()),
      createDevenvGenerateTool(),
      createDevenvValidateTool(executor()),
      createNixBuildTool(executor()),
    ]);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "pristine-python", projectDir: target },
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);

    // A private, empty store: nothing from the local cache is visible, so a
    // template that forces devenv's task/test derivations fails here exactly
    // like it did on CI. The check only evaluates, so inputs are fetched but
    // nothing is built.
    const root = join(workDir, "pristine-store");
    await Promise.all(
      ["store", "state", "log", "conf", "cache"].map((dir) => mkdir(join(root, dir), { recursive: true }))
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NIX_REMOTE: "local",
      NIX_STORE_DIR: join(root, "store"),
      NIX_STATE_DIR: join(root, "state"),
      NIX_LOG_DIR: join(root, "log"),
      NIX_CONF_DIR: join(root, "conf"),
      XDG_CACHE_HOME: join(root, "cache"),
    };
    const check = nix(["flake", "check", "--no-build"], target, env);
    // Store paths are read-only; make the private store removable before the
    // assertion so a failing check still reports its stderr, not a cleanup error.
    spawnSync("chmod", ["-R", "u+w", root]);
    expect(check.status, check.stderr).toBe(0);
  }, 1200000);

  it.skipIf(!nixAvailable)("creates a bare projectName under the temp directory, not in HOME", async () => {
    const nixExecutor = executor();
    const engine = new PipelineEngine(pipelinesDir, [
      createFlakeInitTool(nixExecutor),
      createDevenvGenerateTool(),
      createDevenvValidateTool(nixExecutor),
      createNixBuildTool(nixExecutor),
    ]);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "bare-python-demo" },
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      const projectDir = result.data.outputs.projectDir as string;
      expect(projectDir.startsWith(tmpdir())).toBe(true);
      expect(projectDir.endsWith("/bare-python-demo")).toBe(true);
      await rm(join(projectDir, ".."), { recursive: true, force: true });
    }

    const homeAfter = new Set(await readdir(homedir()).catch(() => []));
    const created = [...homeAfter].filter((entry) => !homeBefore.has(entry));
    expect(created).toEqual([]);
    expect(homeAfter.has("bare-python-demo")).toBe(false);
  }, 1200000);
});
