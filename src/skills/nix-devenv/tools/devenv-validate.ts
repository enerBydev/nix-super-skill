// tools.nix.devenv.validate implementation

import { readFile } from "fs/promises";
import { join, resolve } from "path";
import { parse } from "yaml";
import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult, errorResult, successResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createDevenvValidateTool(_executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.validate",
    description: "Validate devenv.yaml syntax and required configuration fields",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.validate", async (_span) => {
        const options = params as { projectDir: string };
        const path = join(resolve(options.projectDir), "devenv.yaml");
        try {
          const config = parse(await readFile(path, "utf8")) as Record<string, unknown> | null;
          if (!config || typeof config !== "object" || Array.isArray(config)) {
            return errorResult("devenv.yaml must contain a configuration object");
          }
          if (config["version"] !== 1) return errorResult("devenv.yaml version must be 1");
          for (const field of ["languages", "services", "env"]) {
            const value = config[field];
            if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) {
              return errorResult(`${field} must be an object`);
            }
          }
          if (config["packages"] !== undefined && !Array.isArray(config["packages"])) {
            return errorResult("packages must be an array");
          }
          return successResult({ valid: true, path });
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error));
        }
      });
    },
  };
}
