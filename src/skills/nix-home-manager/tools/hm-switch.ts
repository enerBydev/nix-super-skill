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

        if (!options.flake && !options.config) {
          return errorResult("Provide flake or config explicitly; refusing to activate an implicit configuration");
        }
        if (options.flake && options.config) {
          return errorResult("flake and config are mutually exclusive");
        }
        const allowedExtraOptions = new Set(["--dry-run", "--show-trace", "--verbose"]);
        if (options.extraOptions?.some((option) => !allowedExtraOptions.has(option))) {
          return errorResult("extraOptions may only contain --dry-run, --show-trace, or --verbose");
        }

        const args: string[] = ["switch"];

        if (options.flake) {
          args.push("--flake", options.flake);
        }

        if (options.config) {
          args.push("--file", options.config);
        }

        if (options.extraOptions?.length) {
          args.push(...options.extraOptions);
        }

        try {
          const { stdout, stderr } = await execFileAsync("home-manager", args, {
            maxBuffer: 10 * 1024 * 1024,
            timeout: 600000,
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
            { action: "switch", exitCode: (error as { code?: number | string })?.code }
          );
        }
      });
    },
  };
}