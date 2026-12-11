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
        pattern: { type: "string", description: "Option path to look up (e.g., services.postgresql.enable)" },
        exact: { type: "boolean", default: false, description: "Accepted for compatibility; nixos-option always resolves one exact option path" },
        showType: { type: "boolean", default: false, description: "Not supported: nixos-option always prints full details" },
        showDescription: { type: "boolean", default: false, description: "Not supported: nixos-option always prints full details" },
        showDefault: { type: "boolean", default: false, description: "Not supported: nixos-option always prints full details" },
        showExample: { type: "boolean", default: false, description: "Not supported: nixos-option always prints full details" },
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