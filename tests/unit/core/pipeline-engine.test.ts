import { describe, it, expect, vi } from "vitest";
import { PipelineEngine } from "../../../src/core/pipeline-engine.js";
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