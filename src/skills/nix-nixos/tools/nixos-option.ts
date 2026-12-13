// tools.nix.nixos.option implementation

import { Tool } from "../../../core/types.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { lookupNixosOption } from "../../../core/nix-option.js";

/**
 * Looks up one NixOS option. Uses the installed nixos-option executable when
 * present and otherwise evaluates nixpkgs locally with the nix CLI (the
 * backend is reported in metadata).
 */
export function createNixosOptionTool(): Tool {
  return {
    name: "nix.nixos.option",
    description: "Look up NixOS option definitions with full details",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Exact option name (e.g., services.postgresql.enable)" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.option", async (_span) => {
        const options = params as { pattern: string };
        return lookupNixosOption({ pattern: options.pattern });
      });
    },
  };
}
