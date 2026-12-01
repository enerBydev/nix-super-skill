// tools.nix.hm.switch implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export function createHmSwitchTool(): Tool {
  return {
    name: "nix.hm.switch",
    description: "Apply Home Manager configuration",
    parameters: {
      type: "object",
      properties: {
        flake: { type: "string", description: "Flake reference (e.g., .#username)" },
        config: { type: "string", description: "Path to home.nix" },
        extraOptions: { type: "array", items: { type: "string" }, description: "Extra options" },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.hm.switch", async (_span) => {
        const options = params as {
          flake?: string;
          config?: string;
          extraOptions?: string[];
        };

        const args: string[] = ["switch"];

        if (options.flake) {
          args.push("--flake", options.flake);
        }

        if (options.config) {
          args.push("-I", `home-manager-files=${options.config}`);
        }

        if (options.extraOptions?.length) {
          args.push(...options.extraOptions);
        }

        try {
          const { stdout, stderr } = await execFileAsync("home-manager", args, {
            maxBuffer: 10 * 1024 * 1024,
          });

          return successResult({
            action: "switch",
            stdout,
            stderr,
            success: true,
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { action: "switch", exitCode: (error as any)?.exitCode }
          );
        }
      });
    },
  };
}