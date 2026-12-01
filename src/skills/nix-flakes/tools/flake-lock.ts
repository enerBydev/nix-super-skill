// tools.nix.flake.lock implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createFlakeLockTool(): Tool {
  return {
    name: "nix.flake.lock",
    description: "Update flake lock file (alias for flake.update)",
    parameters: {
      type: "object",
      properties: {
        flake: { type: "string", description: "Flake reference (path or URL)" },
        inputs: { type: "array", items: { type: "string" }, description: "Specific inputs to lock" },
      },
      required: ["flake"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.lock", async (_span) => {
        const options = params as {
          flake: string;
          inputs?: string[];
        };

        try {
          const { execFile } = await import("child_process");
          const { promisify } = await import("util");
          const execFileAsync = promisify(execFile);

          const args = ["flake", "lock", "--json"];
          if (options.inputs?.length) {
            for (const input of options.inputs) {
              args.push("--input", input);
            }
          }
          args.push(options.flake);

          const { stdout } = await execFileAsync("nix", args, {
            maxBuffer: 10 * 1024 * 1024,
          });

          const data = JSON.parse(stdout);
          return successResult(data);
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { flake: options.flake }
          );
        }
      });
    },
  };
}