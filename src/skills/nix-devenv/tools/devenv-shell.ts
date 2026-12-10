// tools.nix.devenv.shell implementation

import { existsSync } from "fs";
import { join, resolve } from "path";
import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvShellTool(executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.shell",
    description: "Enter devenv development shell",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml and devenv.nix" },
        command: { type: "array", items: { type: "string" }, description: "Command to run in shell (default: interactive)" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.shell", async (_span) => {
        const options = params as { projectDir: string; command?: string[] };
        const projectDir = resolve(options.projectDir);
        if (!existsSync(join(projectDir, "devenv.nix"))) {
          return errorResult(
            `devenv.nix not found in ${projectDir}; devenv 2.x requires it (run nix.devenv.generate or devenv init)`,
            { projectDir }
          );
        }

        const args = ["shell"];
        if (options.command?.length) {
          args.push("--", ...options.command);
        }

        return executor.run("nixpkgs#devenv", args, { cwd: projectDir });
      });
    },
  };
}
