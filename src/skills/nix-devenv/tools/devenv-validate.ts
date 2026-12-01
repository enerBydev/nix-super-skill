// tools.nix.devenv.validate implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvValidateTool(executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.validate",
    description: "Validate devenv.yaml configuration",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.validate", async (_span) => {
        const options = params as { projectDir: string };
        
        // Use devenv's built-in validation via nix eval
        return executor.eval({
          expression: "builtins.toJSON (import ./devenv.yaml)",
          file: options.projectDir,
        });
      });
    },
  };
}