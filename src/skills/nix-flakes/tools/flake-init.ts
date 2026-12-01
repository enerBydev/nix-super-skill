// tools.nix.flake.init implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { FlakeInitOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createFlakeInitTool(executor: NixExecutor): Tool {
  return {
    name: "nix.flake.init",
    description: "Initialize a new flake from a template",
    parameters: {
      type: "object",
      properties: {
        template: { type: "string", description: "Template flake URL (github:user/repo#template)" },
        targetDir: { type: "string", description: "Target directory for the new flake" },
        overwrite: { type: "boolean", default: false, description: "Overwrite existing files" },
      },
      required: ["template", "targetDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.init", async (_span) => {
        const options = params as unknown as FlakeInitOptions;
        return executor.flakeInit(options);
      });
    },
  };
}