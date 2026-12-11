// tools.nix.nixos.option implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export function createNixosOptionTool(): Tool {
  return {
    name: "nix.nixos.option",
    description: "Look up NixOS option definitions with full details",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Exact option name (e.g., services.postgresql.enable)" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.option", async (_span) => {
        const options = params as { pattern: string };
        const args = [options.pattern];

        try {
          const { stdout } = await execFileAsync("nixos-option", args, {
            maxBuffer: 10 * 1024 * 1024,
            timeout: 60000,
          });

          return successResult(stdout.trim());
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT") {
            return errorResult(
              "nixos-option is not installed; install it with: nix profile install nixpkgs#nixos-option",
              { pattern: options.pattern }
            );
          }
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { pattern: options.pattern }
          );
        }
      });
    },
  };
}