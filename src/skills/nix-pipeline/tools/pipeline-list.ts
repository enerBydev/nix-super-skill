// tools.nix.pipeline.list implementation

import { Tool } from "../../../core/types.js";
import { PipelineEngine } from "../../../core/pipeline-engine.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createPipelineListTool(pipelineEngine: PipelineEngine): Tool {
  return {
    name: "nix.pipeline.list",
    description: "List available Nix pipelines",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    execute: async (_params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.pipeline.list", async (_span) => {
        const pipelines = pipelineEngine.listPipelines();
        return {
          success: true,
          data: { pipelines },
        };
      });
    },
  };
}