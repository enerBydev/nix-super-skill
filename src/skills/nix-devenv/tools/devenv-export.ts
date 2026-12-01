// tools.nix.devenv.export implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvExportTool(executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.export",
    description: "Export devenv configuration to Docker Compose or CI format",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml" },
        format: { type: "string", enum: ["docker-compose", "github-actions", "gitlab-ci"], default: "docker-compose" },
        output: { type: "string", description: "Output file path (default: stdout)" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.export", async (_span) => {
        const options = params as { projectDir: string; format?: string; output?: string };
        
        const args = ["export", "--format", options.format ?? "docker-compose"];
        if (options.output) {
          args.push("--output", options.output);
        }
        
        return executor.run("nixpkgs#devenv", args, { cwd: options.projectDir });
      });
    },
  };
}