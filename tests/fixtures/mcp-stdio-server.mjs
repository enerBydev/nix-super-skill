import { GenericMCPServer } from "../../dist/integrations/generic/mcp-server.js";
import { ClaudeCodeMCPServer } from "../../dist/integrations/claudecode/mcp-server.js";
import { CodexMCPServer } from "../../dist/integrations/codex/mcp-server.js";
import { successResult } from "../../dist/core/types.js";

const tools = [{
  name: "test.echo",
  description: "Echo a value",
  parameters: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
  execute: async (params) => successResult(params),
}];

const kind = process.env.SERVER_KIND;
if (kind === "claudecode") {
  await new ClaudeCodeMCPServer(tools).connect();
} else if (kind === "codex") {
  await new CodexMCPServer(tools).connect();
} else {
  await new GenericMCPServer(tools, { transport: "stdio" }).connectStdio();
}
