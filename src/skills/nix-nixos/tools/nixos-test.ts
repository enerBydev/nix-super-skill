// tools.nix.nixos.test implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export function createNixosTestTool(): Tool {
  return {
    name: "nix.nixos.test",
    description: "Run NixOS VM integration tests",
    parameters: {
      type: "object",
      properties: {
        config: { type: "string", description: "Path to NixOS configuration or flake" },
        vm: { type: "boolean", default: true, description: "Build and run VM test" },
        maxTime: { type: "number", default: 600000, description: "Maximum test time in ms" },
      },
      required: ["config"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.test", async (_span) => {
        const options = params as {
          config: string;
          vm?: boolean;
          maxTime?: number;
        };

        const maxTime = options.maxTime ?? 600000;

        try {
          if (options.vm) {
            const { stdout } = await execFileAsync(
              "nixos-rebuild",
              ["build-vm", "-I", `nixos-config=${options.config}`],
              { maxBuffer: 10 * 1024 * 1024, timeout: maxTime }
            );
            return successResult({ action: "build-vm", stdout, success: true });
          } else {
            const { stdout } = await execFileAsync(
              "nixos-rebuild",
              ["test", "-I", `nixos-config=${options.config}`],
              { maxBuffer: 10 * 1024 * 1024, timeout: maxTime }
            );
            return successResult({ action: "test", stdout, success: true });
          }
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { config: options.config, vm: options.vm }
          );
        }
      });
    },
  };
}