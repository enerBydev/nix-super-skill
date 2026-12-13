import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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

// Pass the features on every call instead of relying on the machine's nix
// configuration: a CI runner may have neither the user nix.conf nor NIX_CONFIG.
const NIX_FEATURES = ["--extra-experimental-features", "nix-command flakes"];

function nix(args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  return spawnSync("nix", [...NIX_FEATURES, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 900000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

// The devShell output is per-system; ask nix for the host system instead of
// hardcoding x86_64-linux so the test also runs on Darwin and aarch64.
let hostSystem: string | undefined;
function currentSystem(): string {
  if (hostSystem === undefined) {
    const result = nix(["eval", "--raw", "--impure", "--expr", "builtins.currentSystem"], tmpdir());
    if (result.status !== 0 || !result.stdout.trim()) {
      throw new Error(`nix eval builtins.currentSystem failed: ${result.stderr}`);
    }
    hostSystem = result.stdout.trim();
  }
  return hostSystem;
}

// Isolates HOME for a test instead of ignoring entries in the real home: with
// an empty HOME and XDG dirs redirected, every created entry is visible, so a
// project written into HOME (the bug these tests guard) shows up as an entry.
// The NixExecutor only forwards allowlisted env vars, so stubbing process.env
// covers the pipeline tools as well as directly spawned nix commands.
async function isolateHome(workDir: string): Promise<string> {
  const home = join(workDir, "home");
  await mkdir(home, { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CACHE_HOME", join(workDir, "xdg", "cache"));
  vi.stubEnv("XDG_DATA_HOME", join(workDir, "xdg", "data"));
  vi.stubEnv("XDG_CONFIG_HOME", join(workDir, "xdg", "config"));
  return home;
}

// Assertion stays strict (no ignore list): with XDG_CACHE_HOME/XDG_DATA_HOME/
// XDG_CONFIG_HOME redirected, nix keeps its own bookkeeping out of HOME, so
// any entry at all means a real write into HOME.
async function expectNothingWrittenToHome(home: string, projectName: string): Promise<void> {
  const entries = await readdir(home);
  expect(entries).toEqual([]);
  expect(entries).not.toContain(projectName);
}

describe("new-project pipeline for Python with real Nix", () => {
  let workDir: string;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), "new-project-python-"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(workDir, { recursive: true, force: true });
  });

  it.skipIf(!nixAvailable)("builds the generated Python project and writes nothing to HOME", async () => {
    const target = join(workDir, "demo-python");
    const home = await isolateHome(workDir);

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

    const devShell = nix(["build", `.#devShells.${currentSystem()}.default`, "--no-link"], target);
    expect(devShell.status, devShell.stderr).toBe(0);

    await expectNothingWrittenToHome(home, "demo-python");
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
      ["store", "state", "log", "conf", "cache", "config"].map((dir) => mkdir(join(root, dir), { recursive: true }))
    );
    // The private NIX_CONF_DIR is self-contained: it declares the features
    // the test uses (the helper also passes them on the command line) and the
    // binary cache so the pristine store can fetch inputs.
    await writeFile(
      join(root, "conf", "nix.conf"),
      [
        "experimental-features = nix-command flakes",
        "substituters = https://cache.nixpkgs.org",
        "trusted-public-keys = cache.nixpkgs.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=",
        "sandbox = false",
        "",
      ].join("\n")
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NIX_REMOTE: "local",
      NIX_STORE_DIR: join(root, "store"),
      NIX_STATE_DIR: join(root, "state"),
      NIX_LOG_DIR: join(root, "log"),
      NIX_CONF_DIR: join(root, "conf"),
      XDG_CACHE_HOME: join(root, "cache"),
      // Hide the developer's ~/.config/nix/nix.conf: the private nix.conf must
      // be the only source of experimental features, as it is on CI.
      XDG_CONFIG_HOME: join(root, "config"),
    };
    const check = nix(["flake", "check", "--no-build"], target, env);
    // Store paths are read-only; make the private store removable before the
    // assertion so a failing check still reports its stderr, not a cleanup error.
    spawnSync("chmod", ["-R", "u+w", root]);
    expect(check.status, check.stderr).toBe(0);
  }, 1200000);

  it.skipIf(!nixAvailable)("creates a bare projectName under the temp directory, not in HOME", async () => {
    const home = await isolateHome(workDir);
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

    await expectNothingWrittenToHome(home, "bare-python-demo");
  }, 1200000);
});
