// tools.nix.build implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { NixBuildOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixBuildTool(executor: NixExecutor): Tool {
  return {
    name: "nix.build",
    description: "Build a Nix derivation and return the store path",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to flake, directory, or .nix file to build" },
        outputs: { type: "array", items: { type: "string" }, description: "Specific outputs to build" },
        noLink: { type: "boolean", default: false, description: "Accepted for compatibility; the server never creates a result symlink" },
        printOutPaths: { type: "boolean", default: false, description: "Return output store paths as a string array instead of JSON build metadata" },
      },
      required: ["path"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.build", async (_span) => {
        const options = params as unknown as NixBuildOptions;
        return executor.build(options);
      });
    },
  };
}