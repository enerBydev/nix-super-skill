import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { createNixEvalTool } from "../../src/skills/nix-core/tools/nix-eval.js";
import { successResult, Tool } from "../../src/core/types.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

// The knowledge tool is not Nix-related; this stub keeps the shipped
// debug-build pipeline runnable while every Nix step executes for real.
const knowledgeStub: Tool = {
  name: "nix.knowledge.query",
  description: "Stub knowledge query",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
  execute: async () => successResult({ results: [] }),
};

describe("pipeline parameters cannot escape into Nix source", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function hostname(): Promise<string> {
    return (await readFile("/etc/hostname", "utf8")).trim();
  }

  async function engine(): Promise<PipelineEngine> {
    const executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["nix-command", "flakes"],
      sandbox: true,
      maxBuildTime: 60000,
    });
    const engine = new PipelineEngine(undefined, [createNixEvalTool(executor), knowledgeStub]);
    await engine.loadPipelines();
    return engine;
  }

  it.skipIf(!nixAvailable)("keeps an injected buildPath from reading /etc/hostname", async () => {
    const expected = await hostname();
    const result = await (await engine()).run({
      pipeline: "debug-build",
      params: { buildPath: "(throw (builtins.readFile /etc/hostname))", errorLog: "x" },
    });

    const text = JSON.stringify(result);
    expect(text).not.toContain(expected);
    expect(result.success).toBe(false);
  });

  it.skipIf(!nixAvailable)("keeps an injected errorLog as a literal string", async () => {
    dir = await mkdtemp(join(tmpdir(), "pipeline-injection-"));
    await writeFile(join(dir, "flake.nix"), "{ inputs = { nixpkgs = null; }; outputs = { self }: {}; }");
    const expected = await hostname();
    const payload = "${builtins.readFile /etc/hostname}";
    const result = await (await engine()).run({
      pipeline: "debug-build",
      params: { buildPath: dir, errorLog: payload },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const text = JSON.stringify(result);
    expect(text).not.toContain(expected);
    if (result.success) {
      expect(result.data.steps[0]!.output).toBe(payload);
    }
  });

  it.skipIf(!nixAvailable)("resolves relative and absolute buildPath parameters", async () => {
    dir = await mkdtemp(join(tmpdir(), "pipeline-injection-"));
    await writeFile(join(dir, "flake.nix"), "{ inputs = { nixpkgs = null; }; outputs = { self }: {}; }");
    const relativePath = relative(process.cwd(), dir);
    expect(relativePath.startsWith("..")).toBe(true);

    const result = await (await engine()).run({
      pipeline: "debug-build",
      params: { buildPath: relativePath, errorLog: "x" },
    });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      expect(result.data.steps[1]!.output).toEqual({ nixpkgs: null });
    }

    const absolute = await (await engine()).run({
      pipeline: "debug-build",
      params: { buildPath: dir, errorLog: "x" },
    });
    expect(absolute.success, absolute.success ? undefined : absolute.error).toBe(true);
  });

  it.skipIf(!nixAvailable)("does not re-expand a value inserted by an earlier token", async () => {
    dir = await mkdtemp(join(tmpdir(), "pipeline-injection-"));
    await writeFile(join(dir, "flake.nix"), "{ inputs = { nixpkgs = null; }; outputs = { self }: {}; }");
    const result = await (await engine()).run({
      pipeline: "debug-build",
      params: { buildPath: dir, errorLog: "{{json buildPath}}" },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      // The inserted literal is not rescanned by the json expansion pass.
      expect(result.data.steps[0]!.output).toBe("{{json buildPath}}");
    }
  });

  it.skipIf(!nixAvailable)("keeps an injected ci-pipeline projectName as a string value", async () => {
    const expected = await hostname();
    const payload = '"; leaked = builtins.readFile /etc/hostname; x = "';
    const result = await (await engine()).run({
      pipeline: "ci-pipeline",
      params: { projectName: payload, language: "rust" },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(JSON.stringify(result)).not.toContain(expected);
    if (result.success) {
      const config = JSON.parse(result.data.steps[0]!.output as string) as {
        projectName: string;
        language: string;
        systems: string[];
      };
      expect(config.projectName).toBe(payload);
      expect(config.language).toBe("rust");
      expect(config.systems).toEqual(["x86_64-linux", "aarch64-linux"]);
    }
  });
});
