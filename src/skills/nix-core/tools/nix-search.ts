// tools.nix.search implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { NixSearchOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixSearchTool(executor: NixExecutor): Tool {
  return {
    name: "nix.search",
    description: "Search nixpkgs for packages, options, or modules",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query" },
        type: { type: "string", enum: ["packages"], default: "packages", description: "Search type (only packages is supported; use nix.option for options)" },
        limit: { type: "number", default: 20, description: "Maximum results to return" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.search", async (_span) => {
        const options = params as unknown as NixSearchOptions;
        return executor.search(options);
      });
    },
  };
}