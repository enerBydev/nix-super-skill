// tools.nix.run implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixRunTool(executor: NixExecutor): Tool {
  return {
    name: "nix.run",
    description: "Run a Nix package ephemerally",
    parameters: {
      type: "object",
      properties: {
        package: { type: "string", description: "Package to run (e.g., nixpkgs#hello, github:user/repo#package)" },
        args: { type: "array", items: { type: "string" }, default: [], description: "Arguments to pass to the package" },
      },
      required: ["package"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.run", async (_span) => {
        const options = params as unknown as { package: string; args: string[] };
        return executor.run(options.package, options.args);
      });
    },
  };
}