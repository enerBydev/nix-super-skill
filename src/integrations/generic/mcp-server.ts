// Generic MCP Server (stdio)

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ResilientStdioServerTransport } from "../stdio-transport.js";
import { McpConformanceTransport, createMcpServer } from "../mcp-conformance.js";
import { registerMcpCatalog } from "../mcp-catalog.js";

export type TransportType = "stdio";

/**
 * Tools for a server, either resolved up front or on first use. A function is
 * called once, when tools/list or tools/call first needs the inventory, so the
 * server can answer `initialize` before building an expensive tool set.
 */
export type McpToolSource = Tool[] | (() => Promise<Tool[]>);

export interface GenericMCPServerConfig {
  transport: TransportType;
  /** Maximum size of a single incoming JSON-RPC message in bytes. */
  maxMessageBytes?: number;
}

export class GenericMCPServer {
  private protocol: AgentProtocol;
  private server: Server;
  private readonly maxMessageBytes: number | undefined;

  constructor(tools: McpToolSource, config: GenericMCPServerConfig) {
    this.maxMessageBytes = config.maxMessageBytes;
    this.protocol = new AgentProtocol(Array.isArray(tools) ? tools : [], Array.isArray(tools) ? {} : { loadTools: tools });
    registerMcpCatalog(this.protocol);
    this.server = createMcpServer(this.protocol);
  }

  async connect(transport: Transport): Promise<void> {
    await this.server.connect(new McpConformanceTransport(transport));
  }

  async connectStdio(): Promise<void> {
    await this.connect(new ResilientStdioServerTransport(process.stdin, process.stdout, {
      maxMessageBytes: this.maxMessageBytes,
    }));
  }
}
