// Generic MCP/REST integration

import { Tool } from "../../core/types.js";
import { GenericMCPServer } from "./mcp-server.js";
import { RestAPI } from "./rest-api.js";

export interface GenericIntegration {
  mcpServer: GenericMCPServer | null;
  restApi: RestAPI | null;
}

export function createGenericIntegration(tools: Tool[]): GenericIntegration {
  return {
    mcpServer: new GenericMCPServer(tools, { transport: "stdio" }),
    restApi: new RestAPI(tools, { port: 3000 }),
  };
}

export { GenericMCPServer, RestAPI };
export { ResilientStdioServerTransport, DEFAULT_MAX_MESSAGE_BYTES } from "../stdio-transport.js";