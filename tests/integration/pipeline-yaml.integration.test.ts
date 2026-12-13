import { describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { successResult, Tool } from "../../src/core/types.js";

const pipelinesDir = fileURLToPath(new URL("../../src/pipelines/", import.meta.url));
const expected = ["ci-pipeline", "debug-build", "generate-module", "migrate-shell", "new-project", "optimize-closure", "update-flake"];
const toolNames = [
  "nix.flake.init", "nix.devenv.generate", "nix.devenv.validate", "nix.build",
  "nix.eval", "nix.knowledge.query", "nix.nixos.module.gen", "nix.flake.update", "nix.flake.check",
];

function mockTools(): Tool[] {
  return toolNames.map((name) => ({
    name,
    description: "Mock tool",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
    execute: vi.fn(async () => successResult({
      data: "ok",
      filePath: "/tmp/module.nix",
      content: "{}",
      targetDir: "/tmp/project",
      projectDir: "/tmp/project",
    })),
  }));
}

const validParams: Record<string, Record<string, unknown>> = {
  "new-project": { language: "rust", projectName: "demo", projectDir: "/tmp/opencode/yaml-demo", useNixosModule: false },
  "migrate-shell": { shellPath: "/tmp/shell.nix", targetDir: "/tmp/demo" },
  "debug-build": { buildPath: "/tmp/demo", errorLog: "example error" },
  "optimize-closure": { flakePath: "/tmp/demo" },
  "ci-pipeline": { projectName: "demo", language: "rust" },
  "update-flake": { flakePath: "/tmp/demo", inputs: ["nixpkgs"] },
  "generate-module": { moduleType: "nixos", moduleName: "demo", outputDir: "/tmp/demo" },
};

describe("YAML pipeline loading", () => {
  it("loads all seven repository pipelines", async () => {
    const engine = new PipelineEngine(pipelinesDir, mockTools());
    await engine.loadPipelines();
    expect(engine.listPipelines().sort()).toEqual(expected);
    for (const name of expected) {
      const pipeline = engine.getPipeline(name);
      expect(pipeline, name).toBeDefined();
      for (const step of pipeline!.steps) {
        if (step.tool === "nix.eval") {
          expect(Object.hasOwn(step.params, "file") && Object.hasOwn(step.params, "expression")).toBe(false);
        }
      }
    }
  });

  it.each(expected)("executes %s with valid typed parameters", async (name) => {
    const engine = new PipelineEngine(pipelinesDir, mockTools());
    await engine.loadPipelines();
    const result = await engine.run({ pipeline: name, params: validParams[name]! });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
  });

  it("applies array defaults and Nix value encoding", async () => {
    const tools = mockTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();
    const result = await engine.run({ pipeline: "ci-pipeline", params: validParams["ci-pipeline"]! });
    expect(result.success).toBe(true);
    const evalTool = tools.find((tool) => tool.name === "nix.eval")!;
    const params = vi.mocked(evalTool.execute).mock.calls[0]![0];
    expect(params.expression).toContain('projectName = "demo"');
    expect(params.expression).toContain('language = "rust"');
    expect(params.expression).toContain('systems = [ "x86_64-linux" "aarch64-linux" ]');
  });

  it("defaults new-project and migrate-shell to packaged templates", async () => {
    const engine = new PipelineEngine(pipelinesDir, mockTools());
    await engine.loadPipelines();

    const newProject = await engine.run({
      pipeline: "new-project",
      params: { language: "rust", projectName: "demo", projectDir: "/tmp/opencode/yaml-demo" },
      dryRun: true,
    });
    expect(newProject.success).toBe(true);
    const newProjectInit = newProject.data?.steps.find((step) => step.id === "init_flake");
    expect((newProjectInit?.output as { params: Record<string, unknown> }).params["template"]).toBe("rust-app");

    const migrate = await engine.run({
      pipeline: "migrate-shell",
      params: { shellPath: "/tmp/shell.nix", targetDir: "/tmp/demo" },
      dryRun: true,
    });
    expect(migrate.success).toBe(true);
    const migrateInit = migrate.data?.steps.find((step) => step.id === "init_flake");
    expect((migrateInit?.output as { params: Record<string, unknown> }).params["template"]).toBe("migrated-project");
  });

  it("rejects enum violations before executing steps", async () => {
    const tools = mockTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();
    const result = await engine.run({
      pipeline: "generate-module",
      params: { ...validParams["generate-module"], moduleType: "invalid" },
    });
    expect(result.success).toBe(false);
    for (const tool of tools) expect(tool.execute).not.toHaveBeenCalled();
  });

  it("rejects missing dependencies during loading", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pipeline-missing-dependency-"));
    try {
      await writeFile(join(dir, "invalid.yaml"), `
name: invalid
description: Invalid dependency
version: "1"
steps:
  - id: first
    tool: test.tool
    dependsOn: [missing]
`);
      const engine = new PipelineEngine(dir, []);
      await expect(engine.loadPipelines()).rejects.toThrow("depends on missing step missing");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects dependency cycles during loading", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pipeline-cycle-"));
    try {
      await writeFile(join(dir, "cycle.yaml"), `
name: cycle
description: Circular dependency
version: "1"
steps:
  - id: first
    tool: test.tool
    dependsOn: [second]
  - id: second
    tool: test.tool
    dependsOn: [first]
`);
      const engine = new PipelineEngine(dir, []);
      await expect(engine.loadPipelines()).rejects.toThrow("circular dependency");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
