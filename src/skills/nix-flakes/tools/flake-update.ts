// tools.nix.flake.update implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createFlakeUpdateTool(executor: NixExecutor): Tool {
  return {
    name: "nix.flake.update",
    description: "Update flake inputs selectively",
    parameters: {
      type: "object",
      properties: {
        flake: { type: "string", description: "Flake reference (path or URL)" },
        inputs: { type: "array", items: { type: "string" }, description: "Specific inputs to update (default: all)" },
      },
      required: ["flake"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.update", async (_span) => {
        const options = params as unknown as { flake: string; inputs?: string[] };
        return executor.flakeUpdate(options.flake, options.inputs);
      });
    },
  };
}