// Generic MCP/REST integration

import { Tool } from "../../core/types.js";
import { GenericMCPServer } from "./mcp-server.js";
import { RestAPI } from "./rest-api.js";

export interface GenericIntegration {
  mcpServer: GenericMCPServer | null;
  restApi: RestAPI | null;
}

export function createGenericIntegration(_tools: Tool[]): GenericIntegration {
  return {
    mcpServer: null,
    restApi: null,
  };
}

export { GenericMCPServer, RestAPI };