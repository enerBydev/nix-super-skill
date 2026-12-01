import { describe, it, expect, beforeEach } from "vitest";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { Tool, ToolResult, successResult, errorResult } from "../../src/core/types.js";

describe("PipelineEngine Integration", () => {
  let engine: PipelineEngine;
  let mockTool: Tool;

  beforeEach(async () => {
    mockTool = {
      name: "test.tool",
      description: "A mock tool for testing",
      parameters: {
        type: "object",
        properties: {
          value: { type: "string" },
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

  it("should list available pipelines", () => {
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
      expect(pipeline.steps.length).toBeGreaterThan(0);
    }
  });

  it("should execute a simple pipeline successfully", async () => {
    // Create a simple pipeline for testing
    const testPipeline = {
      name: "test-pipeline",
      description: "Test pipeline",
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
    };

    // Register the pipeline directly
    (engine as any).pipelines.set("test-pipeline", testPipeline);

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

  it("should return error for missing pipeline", async () => {
    const result = await engine.run({
      pipeline: "nonexistent",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Pipeline not found");
    }
  });

  it("should return error for missing required parameter", async () => {
    const result = await engine.run({
      pipeline: "new-project",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Missing required parameter");
    }
  });
});