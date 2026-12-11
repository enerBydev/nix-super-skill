// tools.nix.nixos.rebuild implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export function createNixosRebuildTool(): Tool {
  return {
    name: "nix.nixos.rebuild",
    description: "Rebuild NixOS system configuration (switch, boot, test, build-vm); switch, boot and test require an explicit flake or config target",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["switch", "boot", "test", "build-vm", "dry-activate"] },
        flake: { type: "string", description: "Flake reference (e.g., .#hostname)" },
        config: { type: "string", description: "Path to configuration.nix" },
        maxTime: { type: "number", default: 600000, description: "Maximum build time in ms" },
      },
      required: ["action"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.rebuild", async (_span) => {
        const options = params as {
          action?: string;
          flake?: string;
          config?: string;
          maxTime?: number;
        };

        const action = options.action;
        const allowedActions = new Set(["switch", "boot", "test", "build-vm", "dry-activate"]);
        if (!action || !allowedActions.has(action)) {
          return errorResult("action must be one of: switch, boot, test, build-vm, dry-activate");
        }
        const flake = options.flake;
        const config = options.config;
        const maxTime = options.maxTime ?? 600000;
        if (!Number.isInteger(maxTime) || maxTime < 1000 || maxTime > 3600000) {
          return errorResult("maxTime must be an integer between 1000 and 3600000 ms");
        }
        if (flake && config) {
          return errorResult("flake and config are mutually exclusive");
        }
        // switch, boot and test activate (or attempt to activate) a
        // configuration; without an explicit target they would act on
        // whatever the host happens to have configured.
        const activatingActions = new Set(["switch", "boot", "test"]);
        if (activatingActions.has(action) && !flake && !config) {
          return errorResult(
            `action ${action} requires an explicit target: provide flake or config; refusing implicit activation`
          );
        }

        const args: string[] = [action];

        if (flake) {
          args.push("--flake", flake);
        }

        if (config) {
          args.push("-I", `nixos-config=${config}`);
        }

        try {
          const { stdout, stderr } = await execFileAsync("nixos-rebuild", args, {
            maxBuffer: 10 * 1024 * 1024,
            timeout: maxTime,
          });

          return successResult({
            action,
            stdout,
            stderr,
            success: true,
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { action, exitCode: (error as { code?: number | string })?.code }
          );
        }
      });
    },
  };
}