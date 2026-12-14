// Codex MCP Server

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ResilientStdioServerTransport } from "../stdio-transport.js";
import { McpConformanceTransport, createMcpServer } from "../mcp-conformance.js";
import { registerMcpCatalog } from "../mcp-catalog.js";

export class CodexMCPServer {
  private protocol: AgentProtocol;
  private server: Server;

  constructor(tools: Tool[]) {
    this.protocol = new AgentProtocol(tools);
    registerMcpCatalog(this.protocol);
    this.server = createMcpServer(this.protocol);
  }

  async connect(): Promise<void> {
    const transport = new ResilientStdioServerTransport();
    await this.server.connect(new McpConformanceTransport(transport));
  }
}
