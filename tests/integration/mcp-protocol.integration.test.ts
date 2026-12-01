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
      method: "initialize",
      params: {},
      id: 1,
    });

    expect(response).toBeDefined();
    expect(response.protocolVersion).toBe("2024-11-05");
    expect(response.serverInfo.name).toBe("nix-super-skill");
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
      method: "tools/list",
      params: {},
      id: 2,
    });

    expect(response).toBeDefined();
    expect(response.tools).toBeDefined();
    expect(response.tools.length).toBe(1);
    expect(response.tools[0].name).toBe("nix.eval");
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
      method: "tools/call",
      params: {
        name: "nix.eval",
        arguments: { expression: "1 + 1" },
      },
      id: 3,
    });

    expect(response).toBeDefined();
    expect(response.content).toBeDefined();
  });
});