// tools.nix.flake.show implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createFlakeShowTool(executor: NixExecutor): Tool {
  return {
    name: "nix.flake.show",
    description: "Show flake outputs with types and descriptions",
    parameters: {
      type: "object",
      properties: {
        flake: { type: "string", description: "Flake reference (path, github:user/repo, etc.)" },
        json: { type: "boolean", default: true, description: "Output as JSON" },
      },
      required: ["flake"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.show", async (_span) => {
        const options = params as unknown as { flake: string; json?: boolean };
        return executor.flakeShow(options.flake);
      });
    },
  };
}