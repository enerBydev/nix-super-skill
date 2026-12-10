// tools.nix.pipeline.run implementation

import { Tool } from "../../../core/types.js";
import { PipelineEngine } from "../../../core/pipeline-engine.js";
import { PipelineRunOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createPipelineRunTool(pipelineEngine: PipelineEngine): Tool {
  return {
    name: "nix.pipeline.run",
    description: "Execute a composed Nix pipeline (new-project, migrate-shell, debug-build, etc.)",
    parameters: {
      type: "object",
      properties: {
        pipeline: { type: "string", description: "Pipeline name to execute" },
        params: { type: "object", description: "Pipeline parameters", additionalProperties: true },
        dryRun: {
          type: "boolean",
          default: false,
          description: "Preview planned steps without executing tools; every step and the top-level result are marked dryRun: true",
        },
      },
      required: ["pipeline", "params"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.pipeline.run", async (_span) => {
        const options = params as unknown as PipelineRunOptions;
        return pipelineEngine.run(options);
      });
    },
  };
}