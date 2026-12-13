// tools.nix.develop implementation

import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { NixDevelopOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createNixDevelopTool(executor: NixExecutor): Tool {
  return {
    name: "nix.develop",
    description: "Run a command inside a flake's devShell (nix develop <flake> --command <argv...>)",
    parameters: {
      type: "object",
      properties: {
        flake: {
          type: "string",
          minLength: 1,
          description: "Flake reference or path (e.g. \".\", \"/tmp/proj\", \"github:user/repo\")",
        },
        command: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          description: "Command and arguments to run in the devShell, as argv tokens (never shell-interpreted)",
        },
        system: { type: "string", description: "Target system (e.g. x86_64-linux); passed as --system only when provided" },
        timeoutMs: {
          type: "integer",
          minimum: 1000,
          maximum: 3600000,
          default: 600000,
          description: "Timeout in milliseconds (default 600000); on timeout the process is killed and timedOut is true",
        },
      },
      required: ["flake", "command"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.develop", async (_span) => {
        const options = params as unknown as NixDevelopOptions;
        return executor.develop(options);
      });
    },
  };
}
