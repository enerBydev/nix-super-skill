// Claude Code MCP Server

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ResilientStdioServerTransport } from "../stdio-transport.js";
import { McpConformanceTransport, createMcpServer } from "../mcp-conformance.js";
import { registerMcpCatalog } from "../mcp-catalog.js";

export class ClaudeCodeMCPServer {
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

// Register Claude Code-specific slash command knowledge
export const CLAUDE_SLASH_COMMANDS: Record<string, string> = {
  "nix:eval": "Evaluate a Nix expression safely",
  "nix:build": "Build a Nix derivation",
  "nix:run": "Run a Nix package ephemerally",
  "nix:search": "Search nixpkgs for packages",
  "nix:option": "Look up NixOS option definitions",
  "nix:doctor": "Run Nix environment diagnostics",
  "nix:flake:init": "Initialize flake from template",
  "nix:flake:show": "Show flake outputs",
  "nix:flake:check": "Check flake validity",
  "nix:flake:update": "Update flake inputs",
  "nix:devenv:up": "Start devenv services",
  "nix:devenv:shell": "Enter devenv development shell",
  "nix:devenv:generate": "Generate devenv.yaml",
  "nix:knowledge:query": "Semantic search over Nix knowledge",
  "nix:pipeline:run": "Execute Nix pipeline",
};
