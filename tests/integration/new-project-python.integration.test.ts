import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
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

function nix(args: string[], cwd: string) {
  return spawnSync("nix", args, { cwd, encoding: "utf8", timeout: 900000, maxBuffer: 64 * 1024 * 1024 });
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
