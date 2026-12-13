import { describe, it, expect, vi } from "vitest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PipelineEngine, resolveProjectTarget } from "../../../src/core/pipeline-engine.js";
import { Tool, ToolResult, successResult } from "../../../src/core/types.js";

describe("PipelineEngine", () => {
  let engine: PipelineEngine;

  beforeEach(async () => {
    const mockTool: Tool = {
      name: "test.tool",
      description: "Mock tool",
      parameters: {
        type: "object",
        properties: {
          value: { type: ["string", "array"] },
        },
        required: ["value"],
        additionalProperties: false,
      },
      execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
        return successResult({ echoed: params.value });
      },
    };

    engine = new PipelineEngine("/tmp", [mockTool]);
    await engine.loadPipelines("/tmp");
  });

  it("should list built-in pipelines", () => {
    const pipelines = engine.listPipelines();
    expect(pipelines).toContain("new-project");
    expect(pipelines).toContain("migrate-shell");
    expect(pipelines).toContain("debug-build");
  });

  it("should get pipeline definition", () => {
    const pipeline = engine.getPipeline("new-project");
    expect(pipeline).toBeDefined();
    if (pipeline) {
      expect(pipeline.name).toBe("new-project");
      expect(pipeline.description).toContain("flake");
    }
  });

  it("should return undefined for unknown pipeline", () => {
    const pipeline = engine.getPipeline("nonexistent");
    expect(pipeline).toBeUndefined();
  });

  it("should execute simple pipeline successfully", async () => {
    // Register a test pipeline directly
    (engine as any).pipelines.set("test-pipeline", {
      name: "test-pipeline",
      description: "Test",
      version: "1.0.0",
      params: {
        value: { type: "string", required: true },
      },
      steps: [
        {
          id: "step1",
          tool: "test.tool",
          params: {
            value: "{{value}}",
          },
        },
      ],
      outputs: {},
    });

    const result = await engine.run({
      pipeline: "test-pipeline",
      params: { value: "hello" },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.steps[0].success).toBe(true);
      expect(result.data.steps[0].output).toEqual({ echoed: "hello" });
    }
  });

  it("should apply defaults and preserve conditional array values", async () => {
    (engine as any).pipelines.set("defaults-test", {
      name: "defaults-test",
      description: "Test defaults",
      version: "1.0.0",
      params: {
        value: { type: "string", default: "fallback" },
        flag: { type: "boolean", default: true },
      },
      steps: [{
        id: "step1",
        tool: "test.tool",
        params: { value: "{{#if flag}}[\"a\", \"b\"]{{else}}[]{{/if}}" },
      }],
      outputs: {},
    });
    const result = await engine.run({ pipeline: "defaults-test", params: {} });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.steps[0].output).toEqual({ echoed: ["a", "b"] });
  });

  it("should interpolate earlier step outputs at execution time", async () => {
    (engine as any).pipelines.set("step-output-test", {
      name: "step-output-test",
      description: "Test step outputs",
      version: "1.0.0",
      params: { value: { type: "string", required: true } },
      steps: [
        { id: "first", tool: "test.tool", params: { value: "{{value}}" } },
        { id: "second", tool: "test.tool", params: { value: "{{first.echoed}}-next" }, dependsOn: ["first"] },
      ],
      outputs: {},
    });
    const result = await engine.run({ pipeline: "step-output-test", params: { value: "hello" } });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.steps[1].output).toEqual({ echoed: "hello-next" });
  });

  it("should return a dry-run plan without executing tools", async () => {
    (engine as any).pipelines.set("dry-run-test", {
      name: "dry-run-test",
      description: "Dry run",
      version: "1.0.0",
      params: { value: { type: "string", required: true } },
      steps: [{ id: "step1", tool: "test.tool", params: { value: "{{value}}" } }],
      outputs: {},
    });
    const tool = (engine as any).tools.get("test.tool");
    const execute = vi.spyOn(tool, "execute");
    const result = await engine.run({ pipeline: "dry-run-test", params: { value: "planned" }, dryRun: true });
    expect(result.success).toBe(true);
    expect(result.metadata).toMatchObject({ dryRun: true });
    expect(execute).not.toHaveBeenCalled();
    if (result.success) {
      expect(result.data.dryRun).toBe(true);
      expect(result.data.steps[0].dryRun).toBe(true);
      expect(result.data.steps[0].output).toEqual({ params: { value: "planned" } });
    }
  });

  it("marks dry-run steps that cannot be planned without executing them", async () => {
    (engine as any).pipelines.set("dry-run-unplannable", {
      name: "dry-run-unplannable",
      description: "Dry run with a step output reference",
      version: "1.0.0",
      params: {},
      steps: [{ id: "second", tool: "test.tool", params: { value: "{{first.echoed}}" }, dependsOn: ["first"] }],
      outputs: {},
    });
    const tool = (engine as any).tools.get("test.tool");
    const execute = vi.spyOn(tool, "execute");
    const result = await engine.run({ pipeline: "dry-run-unplannable", params: {}, dryRun: true });
    expect(result.success).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    if (result.success) {
      expect(result.data.steps[0]).toMatchObject({ id: "second", success: false, dryRun: true });
      expect(result.data.steps[0].error).toContain("Step output not available");
    }
  });

  it("should validate tool inputs during direct pipeline execution", async () => {
    (engine as any).pipelines.set("invalid-tool-input", {
      name: "invalid-tool-input",
      description: "Invalid input",
      version: "1.0.0",
      params: {},
      steps: [{ id: "step1", tool: "test.tool", params: {} }],
      outputs: {},
    });
    const tool = (engine as any).tools.get("test.tool");
    const execute = vi.spyOn(tool, "execute");
    const result = await engine.run({ pipeline: "invalid-tool-input", params: {} });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("Invalid arguments");
    expect(execute).not.toHaveBeenCalled();
  });

  it("should reject unknown parameters", async () => {
    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "rust", projectName: "demo", unknown: true, extra: false },
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Unknown parameters: unknown, extra");
    }
  });

  it("should handle missing required parameter", async () => {
    const result = await engine.run({
      pipeline: "new-project",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Missing required parameters: language, projectName");
    }
  });

  it("should report every parameter validation error at once", async () => {
    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "invalid", unknown: true },
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Unknown parameter: unknown");
      expect(result.error).toContain("Missing required parameter: projectName");
      expect(result.error).toContain("Parameter language must be one of:");
    }
  });

  it("should handle missing pipeline", async () => {
    const result = await engine.run({
      pipeline: "nonexistent",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Pipeline not found");
    }
  });
});

describe("new-project target resolution", () => {
  it("uses an explicit absolute projectDir as-is", () => {
    expect(resolveProjectTarget("demo", "/tmp/opencode/target-demo")).toEqual({
      projectDir: "/tmp/opencode/target-demo",
      temporary: false,
    });
  });

  it("normalizes an explicit projectDir with a trailing separator", () => {
    expect(resolveProjectTarget("demo", "/tmp/opencode/target-demo/")).toEqual({
      projectDir: "/tmp/opencode/target-demo",
      temporary: false,
    });
  });

  it("rejects a relative projectDir", () => {
    expect(resolveProjectTarget("demo", "relative/dir")).toEqual({
      error: 'projectDir must be an absolute path: relative/dir',
    });
  });

  it("rejects .. escaping in projectDir", () => {
    expect(resolveProjectTarget("demo", "/tmp/opencode/../escape")).toEqual({
      error: 'projectDir must not contain "..": /tmp/opencode/../escape',
    });
  });

  it("never treats a bare projectName as a path into the home directory", () => {
    const target = resolveProjectTarget("demo");
    expect("error" in target).toBe(false);
    if (!("error" in target)) {
      expect(target.temporary).toBe(true);
      expect(target.projectDir.startsWith(tmpdir())).toBe(true);
      expect(target.projectDir.endsWith("/demo")).toBe(true);
    }
  });

  it("gives every bare-name call a fresh directory", () => {
    const first = resolveProjectTarget("demo");
    const second = resolveProjectTarget("demo");
    if ("error" in first || "error" in second) throw new Error("unexpected error");
    expect(first.projectDir).not.toBe(second.projectDir);
  });

  it("keeps the parent component short for a long but valid project name", () => {
    const name = "a".repeat(207);
    const target = resolveProjectTarget(name);
    if ("error" in target) throw new Error(target.error);
    const parent = target.projectDir.split("/").at(-2)!;
    expect(parent).toMatch(/^nix-project-[0-9a-f-]{36}$/);
    expect(Buffer.byteLength(parent)).toBeLessThan(255);
    expect(target.projectDir.endsWith(`/${name}`)).toBe(true);
    expect(Buffer.byteLength(name)).toBeLessThan(255);
  });

  it("rejects an absolute projectName unless explicitly allowed", () => {
    expect(resolveProjectTarget("/home/someone/demo")).toEqual({
      error: 'projectName must be a bare name, not an absolute path: /home/someone/demo; pass projectDir for an explicit target',
    });
  });

  it("keeps legacy absolute projectName behavior behind allowAbsoluteName", () => {
    expect(resolveProjectTarget("/tmp/opencode/legacy-demo", undefined, { allowAbsoluteName: true })).toEqual({
      projectDir: "/tmp/opencode/legacy-demo",
      temporary: false,
    });
  });

  it("rejects relative paths and .. in projectName", () => {
    expect(resolveProjectTarget("../escape")).toEqual({ error: 'projectName must not contain "..": ../escape' });
    expect(resolveProjectTarget("nested/demo")).toEqual({
      error: 'projectName must be a bare name (letters, digits, ".", "_", "-") without a path separator: nested/demo; pass projectDir for an explicit target',
    });
    expect(resolveProjectTarget("/tmp/../escape", undefined, { allowAbsoluteName: true })).toEqual({
      error: 'projectName must not contain "..": /tmp/../escape',
    });
  });
});

describe("new-project pipeline target handling", () => {
  const pipelinesDir = new URL("../../../src/pipelines/", import.meta.url).pathname;

  function recordingTools(): Tool[] {
    return ["nix.flake.init", "nix.devenv.generate", "nix.devenv.validate", "nix.build"].map((name) => ({
      name,
      description: "Recording tool",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
      execute: vi.fn(async (params: Record<string, unknown>) => successResult({
        targetDir: params.targetDir,
        flakePath: params.targetDir ? join(String(params.targetDir), "flake.nix") : undefined,
        path: params.projectDir ? join(String(params.projectDir), "devenv.yaml") : undefined,
      })),
    }));
  }

  function calledParams(tools: Tool[], name: string, index = 0): Record<string, unknown> {
    const tool = tools.find((candidate) => candidate.name === name)!;
    return vi.mocked(tool.execute).mock.calls[index]![0];
  }

  it("uses the same resolved projectDir in every step when projectDir is given", async () => {
    const tools = recordingTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "demo", projectDir: "/tmp/opencode/uniform-target" },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(calledParams(tools, "nix.flake.init").targetDir).toBe("/tmp/opencode/uniform-target");
    expect(calledParams(tools, "nix.devenv.generate").projectDir).toBe("/tmp/opencode/uniform-target");
    expect(calledParams(tools, "nix.devenv.validate").projectDir).toBe("/tmp/opencode/uniform-target");
    expect(calledParams(tools, "nix.build").path).toBe("/tmp/opencode/uniform-target");
    if (result.success) expect(result.data.outputs.projectDir).toBe("/tmp/opencode/uniform-target");
  });

  it("resolves a bare projectName once into a temp directory instead of a relative path", async () => {
    const tools = recordingTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "bare-demo" },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const target = calledParams(tools, "nix.flake.init").targetDir as string;
    expect(target.startsWith(tmpdir())).toBe(true);
    expect(target.endsWith("/bare-demo")).toBe(true);
    expect(calledParams(tools, "nix.build").path).toBe(target);
    if (result.success) expect(result.data.outputs.projectDir).toBe(target);
  });

  it("rejects an absolute projectName without allowAbsoluteProjectName before any step runs", async () => {
    const tools = recordingTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: { language: "python", projectName: "/home/someone/demo" },
    });

    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("projectName must be a bare name");
    for (const tool of tools) expect(tool.execute).not.toHaveBeenCalled();
  });

  it("leaves a projectDir declared by a custom pipeline untouched", async () => {
    const tools = recordingTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();
    (engine as any).pipelines.set("validate-existing", {
      name: "validate-existing",
      description: "Custom pipeline that validates an existing directory",
      version: "1.0.0",
      params: { projectDir: { type: "string", required: true } },
      steps: [{ id: "check", tool: "nix.devenv.validate", params: { projectDir: "{{projectDir}}" } }],
      outputs: {},
    });

    // A relative path is rejected for new-project, but a custom pipeline only
    // declared the param; it must receive the caller's value unchanged.
    const result = await engine.run({
      pipeline: "validate-existing",
      params: { projectDir: "relative/dir" },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(calledParams(tools, "nix.devenv.validate").projectDir).toBe("relative/dir");
  });

  it("accepts an absolute projectName when allowAbsoluteProjectName is true", async () => {
    const tools = recordingTools();
    const engine = new PipelineEngine(pipelinesDir, tools);
    await engine.loadPipelines();

    const result = await engine.run({
      pipeline: "new-project",
      params: {
        language: "python",
        projectName: "/tmp/opencode/legacy-target",
        allowAbsoluteProjectName: true,
      },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(calledParams(tools, "nix.flake.init").targetDir).toBe("/tmp/opencode/legacy-target");
    expect(calledParams(tools, "nix.build").path).toBe("/tmp/opencode/legacy-target");
  });
});