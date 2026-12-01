// tools.nix.option implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { NixOptionOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixOptionTool(executor: NixExecutor): Tool {
  return {
    name: "nix.option",
    description: "Look up NixOS option definitions with full details",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Option pattern to search (e.g., services.postgresql.*)" },
        exact: { type: "boolean", default: false, description: "Exact match only" },
        showType: { type: "boolean", default: true, description: "Show option type" },
        showDescription: { type: "boolean", default: true, description: "Show description" },
        showDefault: { type: "boolean", default: true, description: "Show default value" },
        showExample: { type: "boolean", default: true, description: "Show example value" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.option", async (_span) => {
        const options = params as unknown as NixOptionOptions;
        return executor.option(options);
      });
    },
  };
}