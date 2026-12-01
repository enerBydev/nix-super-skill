// tools.nix.flake.check implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createFlakeCheckTool(executor: NixExecutor): Tool {
  return {
    name: "nix.flake.check",
    description: "Run full flake checks (eval, build, tests) for all systems",
    parameters: {
      type: "object",
      properties: {
        flake: { type: "string", description: "Flake reference" },
        allSystems: { type: "boolean", default: true, description: "Check all supported systems" },
        keepGoing: { type: "boolean", default: false, description: "Continue on errors" },
      },
      required: ["flake"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.check", async (_span) => {
        const options = params as unknown as { flake: string; allSystems?: boolean; keepGoing?: boolean };
        return executor.flakeCheck(options.flake, options.allSystems);
      });
    },
  };
}