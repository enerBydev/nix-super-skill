import { describe, it, expect, beforeEach } from "vitest";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { Tool, ToolResult, successResult } from "../../src/core/types.js";

describe("Pipeline Execution Integration", () => {
  let engine: PipelineEngine;
  let mockTool: Tool;

  beforeEach(async () => {
    mockTool = {
      name: "test.tool",
      description: "Mock tool for testing",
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

  it("should execute pipeline with correct step order", async () => {
    // Register a multi-step pipeline
    (engine as any).pipelines.set("multi-step", {
      name: "multi-step",
      description: "Multi-step test",
      version: "1.0.0",
      params: {
        value: { type: "string", required: true },
      },
      steps: [
        {
          id: "step1",
          tool: "test.tool",
          params: { value: "{{value}}" },
        },
        {
          id: "step2",
          tool: "test.tool",
          params: { value: "{{value}}-step2" },
          dependsOn: ["step1"],
        },
      ],
      outputs: {},
    });

    const result = await engine.run({
      pipeline: "multi-step",
      params: { value: "hello" },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.steps.length).toBe(2);
      expect(result.data.steps[0].success).toBe(true);
      expect(result.data.steps[1].success).toBe(true);
    }
  });

  it("should handle step failure gracefully", async () => {
    // Create a tool that always fails
    const failTool: Tool = {
      name: "fail.tool",
      description: "Always fails",
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
      execute: async (): Promise<ToolResult> => {
        return { success: false, error: "Intentional failure" };
      },
    };

    const failEngine = new PipelineEngine("/tmp", [failTool]);
    await failEngine.loadPipelines("/tmp");

    (failEngine as any).pipelines.set("fail-pipeline", {
      name: "fail-pipeline",
      description: "Fails on purpose",
      version: "1.0.0",
      params: {},
      steps: [
        {
          id: "fail-step",
          tool: "fail.tool",
          params: {},
        },
      ],
      outputs: {},
    });

    const result = await failEngine.run({
      pipeline: "fail-pipeline",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Intentional failure");
    }
  });

  it("should interpolate parameters correctly", async () => {
    // Register pipeline with parameter interpolation
    (engine as any).pipelines.set("interpolation-test", {
      name: "interpolation-test",
      description: "Test parameter interpolation",
      version: "1.0.0",
      params: {
        name: { type: "string", required: true },
        greeting: { type: "string", required: true },
      },
      steps: [
        {
          id: "greet",
          tool: "test.tool",
          params: { value: "{{greeting}}, {{name}}!" },
        },
      ],
      outputs: {},
    });

    const result = await engine.run({
      pipeline: "interpolation-test",
      params: { name: "World", greeting: "Hello" },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.steps[0].output).toEqual({ echoed: "Hello, World!" });
    }
  });
});