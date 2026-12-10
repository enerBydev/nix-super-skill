// tools.nix.devenv.up implementation

import { existsSync } from "fs";
import { join, resolve } from "path";
import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvUpTool(executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.up",
    description: "Start devenv processes using process-compose",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml and devenv.nix" },
        detached: { type: "boolean", default: false, description: "Run in background" },
        services: { type: "array", items: { type: "string" }, description: "Specific processes to start (default: all)" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.up", async (_span) => {
        const options = params as { projectDir: string; detached?: boolean; services?: string[] };
        const projectDir = resolve(options.projectDir);
        if (!existsSync(join(projectDir, "devenv.nix"))) {
          return errorResult(
            `devenv.nix not found in ${projectDir}; devenv 2.x requires it (run nix.devenv.generate or devenv init)`,
            { projectDir }
          );
        }

        // devenv 2.x takes process names positionally; there is no --service.
        const args = ["up"];
        if (options.detached) args.push("--detach");
        if (options.services?.length) args.push(...options.services);

        return executor.run("nixpkgs#devenv", args, { cwd: projectDir });
      });
    },
  };
}
