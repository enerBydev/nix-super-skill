import { describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PipelineEngine } from "../../../src/core/pipeline-engine.js";
import { createPipelineListTool } from "../../../src/skills/nix-pipeline/tools/pipeline-list.js";
import { createPipelineRunTool } from "../../../src/skills/nix-pipeline/tools/pipeline-run.js";
import { successResult, type Tool } from "../../../src/core/types.js";

const echoTool: Tool = {
  name: "test.echo",
  description: "Echo params",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
  execute: async (params) => successResult(params),
};

async function engineWithBuiltins(): Promise<PipelineEngine> {
  const engine = new PipelineEngine(undefined, [echoTool]);
  await engine.loadPipelines();
  return engine;
}

describe("nix-pipeline tools", () => {
  it("lists the builtin pipelines through the tool", async () => {
    const engine = await engineWithBuiltins();
    const result = await createPipelineListTool(engine).execute({});

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.pipelines).toEqual(engine.listPipelines());
      expect(result.data.pipelines).toEqual(expect.arrayContaining(["new-project", "migrate-shell", "debug-build"]));
    }
  });

  it("rejects unknown pipelines with a structured error", async () => {
    const engine = await engineWithBuiltins();
    const result = await createPipelineRunTool(engine).execute({ pipeline: "missing", params: {} });

    expect(result).toMatchObject({ success: false, error: "Pipeline not found: missing" });
  });

  it("validates required params before running steps", async () => {
    const engine = await engineWithBuiltins();
    const result = await createPipelineRunTool(engine).execute({ pipeline: "new-project", params: {} });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("language");
  });

  it("previews interpolated steps in dry-run mode without executing tools", async () => {
    const engine = await engineWithBuiltins();
    const executed: string[] = [];
    engine.registerTool({
      name: "nix.devenv.generate",
      description: "stub",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
      execute: async () => {
        executed.push("generate");
        return successResult(null);
      },
    });

    const result = await createPipelineRunTool(engine).execute({
      pipeline: "new-project",
      params: { language: "rust", projectName: "demo", projectDir: "/tmp/opencode/demo" },
      dryRun: true,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.steps.map((step) => step.id)).toEqual([
        "init_flake", "generate_devenv", "validate", "first_build",
      ]);
      const devenvStep = result.data.steps.find((step) => step.id === "generate_devenv");
      expect(devenvStep?.output?.params).toMatchObject({ projectDir: "/tmp/opencode/demo", language: "rust" });
    }
    expect(executed).toEqual([]);
  });

  it("runs a YAML pipeline end to end with real steps", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pipeline-tool-"));
    try {
      await writeFile(join(dir, "echo.yaml"), `name: echo-pipeline
description: Echo through YAML
version: 1.0.0
params:
  - name: value
    type: string
    required: true
steps:
  - id: echo
    tool: test.echo
    params:
      value: "{{value}}"
outputs:
  echoed: echo.value
`);
      const engine = new PipelineEngine(dir, [echoTool]);
      await engine.loadPipelines();

      const result = await createPipelineRunTool(engine).execute({
        pipeline: "echo-pipeline",
        params: { value: "hello" },
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.outputs).toEqual({ echoed: "hello" });
        expect(result.data.steps[0]).toMatchObject({ id: "echo", tool: "test.echo", success: true });
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects YAML pipelines with invalid step references", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pipeline-invalid-"));
    try {
      await writeFile(join(dir, "bad.yaml"), `name: bad
description: Broken
version: 1.0.0
steps:
  - id: step
    tool: test.echo
    dependsOn: ["missing"]
`);
      const engine = new PipelineEngine(dir, [echoTool]);
      await expect(engine.loadPipelines()).rejects.toThrow(/depends on missing step missing/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
