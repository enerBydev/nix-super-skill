// Claude Code integration (MCP + slash commands)

import { Tool } from "../../core/types.js";
import { ClaudeCodeMCPServer } from "./mcp-server.js";
import { CLAUDE_SLASH_COMMANDS, listSlashCommands, getSlashCommand } from "./slash-commands.js";

export interface ClaudeCodeIntegration {
  slashCommands: typeof CLAUDE_SLASH_COMMANDS;
  mcpServer: ClaudeCodeMCPServer | null;
}

export function createClaudeCodeIntegration(tools: Tool[]): ClaudeCodeIntegration {
  return {
    slashCommands: CLAUDE_SLASH_COMMANDS,
    mcpServer: new ClaudeCodeMCPServer(tools),
  };
}

export { ClaudeCodeMCPServer, listSlashCommands, getSlashCommand };