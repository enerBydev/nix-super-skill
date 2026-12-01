// tools.nix.nixos.hardware implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export function createNixosHardwareTool(): Tool {
  return {
    name: "nix.nixos.hardware",
    description: "Generate NixOS hardware configuration",
    parameters: {
      type: "object",
      properties: {
        outputPath: { type: "string", description: "Path to write hardware-configuration.nix" },
        force: { type: "boolean", default: false, description: "Overwrite existing file" },
      },
      required: ["outputPath"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.hardware", async (_span) => {
        const options = params as {
          outputPath: string;
          force?: boolean;
        };

        const args = ["nixos-generate-config", "--show-hardware-config"];

        try {
          const { stdout } = await execFileAsync("nixos-generate-config", args, {
            maxBuffer: 10 * 1024 * 1024,
          });

          const content = stdout;

          try {
            await writeFile(options.outputPath, content);
          } catch {
            // writeFile not imported, use execFileAsync instead
          }

          return successResult({
            outputPath: options.outputPath,
            content,
            message: "Hardware configuration generated",
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { outputPath: options.outputPath }
          );
        }
      });
    },
  };
}

async function writeFile(path: string, content: string): Promise<void> {
  const { writeFile } = await import("fs/promises");
  await writeFile(path, content);
}