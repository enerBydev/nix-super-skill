import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { GenericMCPServer } from "../../src/integrations/generic/mcp-server.js";
import { successResult, Tool } from "../../src/core/types.js";

const tools: Tool[] = [
  {
    name: "test.echo",
    description: "Echo a value",
    parameters: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: false,
    },
    execute: async (params) => successResult({ value: params.value }),
  },
  {
    name: "test.empty",
    description: "Return no data",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => successResult(undefined),
  },
];

describe("Generic MCP SDK transport", () => {
  it("supports initialize, tools/list, tools/call, and protocol errors", async () => {
    const server = new GenericMCPServer(tools, { transport: "stdio" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" }, { capabilities: {} });

    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(["test.echo", "test.empty"]);

      const called = await client.callTool({ name: "test.echo", arguments: { value: "hello" } });
      expect(called.content).toEqual([{ type: "text", text: JSON.stringify({ value: "hello" }) }]);

      const empty = await client.callTool({ name: "test.empty", arguments: {} });
      expect(empty.content).toEqual([{ type: "text", text: "null" }]);

      const invalid = await client.callTool({ name: "test.echo", arguments: {} }).catch((error: unknown) => error);
      expect(invalid).toBeInstanceOf(Error);
      expect((invalid as { code?: number }).code).toBe(-32602);
      expect((invalid as { data?: { reason?: string; issues?: unknown[] } }).data).toMatchObject({ reason: "SCHEMA" });
      expect((invalid as { data?: { issues?: unknown[] } }).data?.issues?.length).toBe(1);
    } finally {
      await client.close();
      await serverTransport.close();
    }
  });
});
