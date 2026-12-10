// Generic MCP Server (stdio)

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ListPromptsRequestSchema,
  ReadResourceRequestSchema,
  GetPromptRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ToolResult } from "../../core/types.js";
import { ResilientStdioServerTransport } from "../stdio-transport.js";

export type TransportType = "stdio";

export interface GenericMCPServerConfig {
  transport: TransportType;
  /** Maximum size of a single incoming JSON-RPC message in bytes. */
  maxMessageBytes?: number;
}

export class GenericMCPServer {
  private protocol: AgentProtocol;
  private server: Server;
  private readonly maxMessageBytes: number | undefined;

  constructor(tools: Tool[], config: GenericMCPServerConfig) {
    this.maxMessageBytes = config.maxMessageBytes;
    this.protocol = new AgentProtocol(tools);
    this.server = new Server(
      {
        name: "nix-super-skill",
        version: "0.1.0",
      },
      {
        capabilities: {
          tools: {},
          resources: {},
          prompts: {},
        },
      }
    );

    this.setupHandlers();
  }

  private setupHandlers(): void {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: this.protocol.listTools().map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.annotations ? { annotations: t.annotations } : {}),
        })),
      };
    });

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: args } = request.params;
      const result: ToolResult = await this.protocol.callTool(name, args ?? {});
      if (result.success) {
        return {
          content: [{ type: "text", text: JSON.stringify(result.data ?? null) }],
        };
      }
      return {
        isError: true,
        content: [{ type: "text", text: result.error ?? "Unknown error" }],
      };
    });

    this.server.setRequestHandler(ListResourcesRequestSchema, async () => {
      return {
        resources: this.protocol.listResources(),
      };
    });

    this.server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      return this.protocol.readResource(request.params.uri);
    });

    this.server.setRequestHandler(ListPromptsRequestSchema, async () => {
      return {
        prompts: this.protocol.listPrompts(),
      };
    });

    this.server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      return this.protocol.getPrompt(request.params.name, request.params.arguments);
    });
  }

  async connect(transport: Transport): Promise<void> {
    await this.server.connect(transport);
  }

  async connectStdio(): Promise<void> {
    await this.connect(new ResilientStdioServerTransport(process.stdin, process.stdout, {
      maxMessageBytes: this.maxMessageBytes,
    }));
  }
}