// tools.nix.doctor implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixDoctorTool(executor: NixExecutor): Tool {
  return {
    name: "nix.doctor",
    description: "Run Nix environment diagnostics and health checks",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
    execute: async (_params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.doctor", async (_span) => {
        return executor.doctor();
      });
    },
  };
}