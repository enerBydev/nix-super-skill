// tools.nix.devenv.up implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvUpTool(executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.up",
    description: "Start devenv processes using process-compose",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml" },
        detached: { type: "boolean", default: false, description: "Run in background" },
        services: { type: "array", items: { type: "string" }, description: "Specific services to start (default: all)" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.up", async (_span) => {
        const options = params as { projectDir: string; detached?: boolean; services?: string[] };
        
        const args = ["up"];
        if (options.detached) args.push("--detach");
        if (options.services?.length) {
          for (const svc of options.services) {
            args.push("--service", svc);
          }
        }
        
        return executor.run("nixpkgs#devenv", args, { cwd: options.projectDir });
      });
    },
  };
}