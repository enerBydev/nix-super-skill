// Codex integration (MCP)

import { Tool } from "../../core/types.js";
import { CodexMCPServer } from "./mcp-server.js";

export interface CodexIntegration {
  mcpServer: CodexMCPServer | null;
}

export function createCodexIntegration(tools: Tool[]): CodexIntegration {
  return {
    mcpServer: new CodexMCPServer(tools),
  };
}

export { CodexMCPServer };