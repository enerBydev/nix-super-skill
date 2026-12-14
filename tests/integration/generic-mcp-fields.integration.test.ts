import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { GenericMCPServer } from "../../src/integrations/generic/mcp-server.js";
import { AgentProtocol } from "../../src/core/agent-protocol.js";
import { successResult, type Tool } from "../../src/core/types.js";
import {
  NIX_KNOWLEDGE_PROMPT,
  NIX_WORKFLOW_PROMPT,
  SKILL_MD_URI,
  USAGE_MD_URI,
} from "../../src/integrations/mcp-catalog.js";

const echoTool: Tool = {
  name: "test.echo",
  description: "Echo a value",
  parameters: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
  execute: async (params) => successResult({ value: params.value }),
};

interface SessionHandles {
  protocol: AgentProtocol;
  client: Client;
  close: () => Promise<void>;
}

// GenericMCPServer builds its AgentProtocol privately and has no public
// resource/prompt registration, so this reaches the real protocol instance to
// seed resources and prompts, then drives the server over a linked in-memory
// transport exactly like a real MCP client would.
async function genericSession(tools: Tool[]): Promise<SessionHandles> {
  const server = new GenericMCPServer(tools, { transport: "stdio" });
  const protocol = (server as unknown as { protocol: AgentProtocol }).protocol;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "generic-fields", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return {
    protocol,
    client,
    close: async () => {
      await client.close();
      await serverTransport.close();
    },
  };
}

describe("Generic MCP server resources and prompts", () => {
  it("lists and reads registered resources", async () => {
    const { protocol, client, close } = await genericSession([echoTool]);
    protocol.registerResource({
      uri: "nix://option/services.nginx.enable",
      name: "services.nginx.enable",
      description: "Enable nginx",
      mimeType: "text/plain",
      text: "services.nginx.enable = true;",
    });
    protocol.registerResource({ uri: "nix://option/empty", name: "empty" });

    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(["test.echo"]);
      expect(listed.tools[0]?.inputSchema).toMatchObject({ required: ["value"] });

      const listedResources = await client.listResources();
      expect(listedResources.resources.map((resource) => resource.uri)).toEqual([
        SKILL_MD_URI,
        USAGE_MD_URI,
        "nix://option/services.nginx.enable",
        "nix://option/empty",
      ]);
      expect(listedResources.resources[2]).toMatchObject({ name: "services.nginx.enable", mimeType: "text/plain" });

      const read = await client.readResource({ uri: "nix://option/services.nginx.enable" });
      expect(read.contents).toEqual([
        { uri: "nix://option/services.nginx.enable", text: "services.nginx.enable = true;" },
      ]);

      await expect(client.readResource({ uri: "nix://option/empty" })).rejects.toThrow(/no text content/);
      await expect(client.readResource({ uri: "nix://option/missing" })).rejects.toThrow(/Resource not found/);
    } finally {
      await close();
    }
  });

  it("lists and renders registered prompts, rejecting missing arguments", async () => {
    const { protocol, client, close } = await genericSession([echoTool]);
    protocol.registerPrompt({
      name: "explain",
      description: "Explain a Nix option",
      template: "Explain {{option}} for {{audience}}",
      arguments: [
        { name: "option", description: "Option name", required: true },
        { name: "audience", description: "Audience", required: false },
      ],
    });
    protocol.registerPrompt({ name: "empty", description: "No template" });

    try {
      const listed = await client.listPrompts();
      expect(listed.prompts.map((prompt) => prompt.name)).toEqual([
        NIX_WORKFLOW_PROMPT,
        NIX_KNOWLEDGE_PROMPT,
        "explain",
        "empty",
      ]);
      expect(listed.prompts[2]?.arguments).toHaveLength(2);

      const rendered = await client.getPrompt({ name: "explain", arguments: { option: "services.nginx.enable" } });
      expect(rendered.messages).toEqual([
        { role: "user", content: { type: "text", text: "Explain services.nginx.enable for " } },
      ]);

      await expect(client.getPrompt({ name: "explain", arguments: {} })).rejects.toThrow(/Missing prompt argument/);
      await expect(client.getPrompt({ name: "empty" })).rejects.toThrow(/no template/);
      await expect(client.getPrompt({ name: "missing" })).rejects.toThrow(/Prompt not found/);
    } finally {
      await close();
    }
  });

  it("returns a generic tool error when the tool fails without a message", async () => {
    const silentFailure: Tool = {
      name: "test.silent-failure",
      description: "Fails without a message",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
      execute: async () => ({ success: false }),
    };
    const { client, close } = await genericSession([silentFailure]);

    try {
      const result = await client.callTool({ name: "test.silent-failure", arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "Unknown error" }]);
    } finally {
      await close();
    }
  });
});
