// tools.nix.eval implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { NixEvalOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixEvalTool(executor: NixExecutor): Tool {
  return {
    name: "nix.eval",
    description: "Evaluate a Nix expression with timeout and output limits",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "Nix expression to evaluate" },
        file: { type: "string", description: "Optional file path to evaluate" },
        args: { type: "object", description: "Arguments to pass (--argstr)", additionalProperties: { type: "string" } },
        strict: { type: "boolean", default: true, description: "Evaluate without --impure (default: true)" },
        json: { type: "boolean", default: true, description: "Output as JSON" },
        timeoutMs: {
          type: "integer",
          minimum: 1000,
          maximum: 3600000,
          description:
            "Timeout in milliseconds for this evaluation (1000-3600000). Defaults to nix.maxBuildTime (300000 = 5 min). The MCP client request timeout must be at least as long. On expiry the error names this parameter.",
        },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.eval", async (_span) => {
        const options = params as unknown as NixEvalOptions;
        return executor.eval(options);
      });
    },
  };
}