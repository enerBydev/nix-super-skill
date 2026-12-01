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
        pattern: { type: "string", description: "Option pattern to search (e.g., services.postgresql.*)" },
        exact: { type: "boolean", default: false, description: "Exact match only" },
        showType: { type: "boolean", default: true, description: "Show option type" },
        showDescription: { type: "boolean", default: true, description: "Show description" },
        showDefault: { type: "boolean", default: true, description: "Show default value" },
        showExample: { type: "boolean", default: true, description: "Show example value" },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.option", async (_span) => {
        const options = params as {
          pattern: string;
          exact?: boolean;
          showType?: boolean;
          showDescription?: boolean;
          showDefault?: boolean;
          showExample?: boolean;
        };

        const args = ["nixos-option", "--json", options.pattern];

        if (options.exact) args.push("--exact");
        if (options.showType) args.push("--show-type");
        if (options.showDescription) args.push("--show-description");
        if (options.showDefault) args.push("--show-default");
        if (options.showExample) args.push("--show-example");

        try {
          const { stdout } = await execFileAsync("nixos-option", args, {
            maxBuffer: 10 * 1024 * 1024,
          });

          const data = JSON.parse(stdout);
          return successResult(data);
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { pattern: options.pattern }
          );
        }
      });
    },
  };
}