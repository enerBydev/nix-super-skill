import { describe, it, expect } from "vitest";
import { AgentProtocol, MCPServer } from "../../src/core/agent-protocol.js";
import { Tool, ToolResult, successResult } from "../../src/core/types.js";

describe("MCP Protocol Integration", () => {
  it("should list tools correctly", () => {
    const tools: Tool[] = [
      {
        name: "nix.eval",
        description: "Evaluate Nix expression",
        parameters: {
          type: "object",
          properties: {
            expression: { type: "string" },
          },
          required: ["expression"],
          additionalProperties: false,
        },
        execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
          return successResult({ evaluated: params.expression });
        },
      },
    ];

    const protocol = new AgentProtocol(tools);
    const listed = protocol.listTools();
    expect(listed.length).toBe(1);
    expect(listed[0].name).toBe("nix.eval");
    expect(listed[0].description).toBe("Evaluate Nix expression");
  });

  it("should call tool successfully", async () => {
    const tools: Tool[] = [
      {
        name: "nix.eval",
        description: "Evaluate Nix expression",
        parameters: {
          type: "object",
          properties: {
            expression: { type: "string" },
          },
          required: ["expression"],
          additionalProperties: false,
        },
        execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
          return successResult({ result: 42 });
        },
      },
    ];

    const protocol = new AgentProtocol(tools);
    const result = await protocol.callTool("nix.eval", { expression: "1 + 1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.result).toBe(42);
    }
  });

  it("should handle tool not found", async () => {
    const protocol = new AgentProtocol([]);
    const result = await protocol.callTool("nonexistent", {});
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Tool not found");
    }
  });

  it("should handle MCP initialize", async () => {
    const protocol = new AgentProtocol([]);
    const server = new MCPServer(protocol, { name: "nix-super-skill", version: "0.1.0" });
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      method: "initialize",
      params: {},
      id: 1,
    });

    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(1);
    expect(response.result.protocolVersion).toBe("2024-11-05");
    expect(response.result.serverInfo.name).toBe("nix-super-skill");
  });

  it("should handle MCP tools/list", async () => {
    const tools: Tool[] = [
      {
        name: "nix.eval",
        description: "Evaluate Nix expression",
        parameters: {
          type: "object",
          properties: {
            expression: { type: "string" },
          },
          required: ["expression"],
          additionalProperties: false,
        },
        execute: async (): Promise<ToolResult> => {
          return successResult({});
        },
      },
    ];

    const protocol = new AgentProtocol(tools);
    const server = new MCPServer(protocol, { name: "nix-super-skill", version: "0.1.0" });
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      method: "tools/list",
      params: {},
      id: 2,
    });

    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(2);
    expect(response.result.tools).toBeDefined();
    expect(response.result.tools.length).toBe(1);
    expect(response.result.tools[0].name).toBe("nix.eval");
  });

  it("should handle MCP tools/call", async () => {
    const tools: Tool[] = [
      {
        name: "nix.eval",
        description: "Evaluate Nix expression",
        parameters: {
          type: "object",
          properties: {
            expression: { type: "string" },
          },
          required: ["expression"],
          additionalProperties: false,
        },
        execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
          return successResult({ result: 42 });
        },
      },
    ];

    const protocol = new AgentProtocol(tools);
    const server = new MCPServer(protocol, { name: "nix-super-skill", version: "0.1.0" });
    const response = await server.handleRequest({
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        name: "nix.eval",
        arguments: { expression: "1 + 1" },
      },
      id: 3,
    });

    expect(response.jsonrpc).toBe("2.0");
    expect(response.id).toBe(3);
    expect(response.result.content).toBeDefined();
  });

  it("should return JSON-RPC errors for invalid requests and unknown methods", async () => {
    const server = new MCPServer(new AgentProtocol([]), { name: "nix-super-skill", version: "0.1.0" });
    expect(await server.handleRequest(null)).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600 },
    });
    expect(await server.handleRequest({ jsonrpc: "2.0", method: "missing", id: 9 })).toMatchObject({
      jsonrpc: "2.0",
      id: 9,
      error: { code: -32601 },
    });
  });
});