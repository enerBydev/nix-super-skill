import { describe, it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { ClaudeCodeMCPServer } from "../../src/integrations/claudecode/mcp-server.js";
import { CodexMCPServer } from "../../src/integrations/codex/mcp-server.js";
import { errorResult, successResult, type Tool } from "../../src/core/types.js";
import {
  NIX_KNOWLEDGE_PROMPT,
  NIX_WORKFLOW_PROMPT,
  SKILL_MD_URI,
  USAGE_MD_URI,
} from "../../src/integrations/mcp-catalog.js";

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
    name: "test.fail",
    description: "Always fails",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => errorResult("boom"),
  },
];

// The agent MCP servers keep the SDK Server private; the transport is the only
// public seam today, so the test reaches the inner server to connect a linked
// in-memory transport instead of spawning a stdio child process.
function innerServer(instance: object): Server {
  return (instance as unknown as { server: Server }).server;
}

async function exerciseServer(instance: object): Promise<void> {
  const server = innerServer(instance);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "agent-test-client", version: "1.0.0" }, { capabilities: {} });

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const listed = await client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual(["test.echo", "test.fail"]);
    expect(listed.tools[0]).toMatchObject({
      description: "Echo a value",
      inputSchema: { required: ["value"], additionalProperties: false },
    });

    const echoed = await client.callTool({ name: "test.echo", arguments: { value: "hello" } });
    expect(echoed.content).toEqual([{ type: "text", text: JSON.stringify({ value: "hello" }) }]);
    expect(echoed.isError).toBeFalsy();

    const failed = await client.callTool({ name: "test.fail", arguments: {} });
    expect(failed.isError).toBe(true);
    expect(failed.content).toEqual([{ type: "text", text: "boom" }]);

    const unknown = await client.callTool({ name: "test.missing", arguments: {} });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.content)).toContain("Tool not found: test.missing");

    const invalid = await client.callTool({ name: "test.echo", arguments: {} }).catch((error: unknown) => error);
    expect(invalid).toBeInstanceOf(Error);
    expect((invalid as { code?: number }).code).toBe(-32602);
    expect((invalid as { data?: { issues?: unknown[] } }).data?.issues?.length).toBe(1);

    const resources = await client.listResources();
    expect(resources.resources.map((resource) => resource.uri)).toEqual([SKILL_MD_URI, USAGE_MD_URI]);
    expect(resources.resources[0]).toMatchObject({ name: "SKILL.md", mimeType: "text/markdown" });
    const usage = await client.readResource({ uri: USAGE_MD_URI });
    expect(usage.contents[0]?.text).toContain("# Agent Usage Contract");

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((prompt) => prompt.name)).toEqual([NIX_WORKFLOW_PROMPT, NIX_KNOWLEDGE_PROMPT]);
    const rendered = await client.getPrompt({
      name: NIX_WORKFLOW_PROMPT,
      arguments: { task: "inspect the flake" },
    });
    expect(rendered.messages[0]?.content).toMatchObject({
      type: "text",
      text: expect.stringContaining("inspect the flake"),
    });

    await expect(client.readResource({ uri: "nix://missing" })).rejects.toThrow(/Resource not found/);
    await expect(client.getPrompt({ name: "missing" })).rejects.toThrow(/Prompt not found/);
    await expect(client.getPrompt({ name: NIX_WORKFLOW_PROMPT, arguments: {} })).rejects.toThrow(
      /Missing prompt argument: task/
    );
  } finally {
    await client.close();
    await serverTransport.close();
  }
}

describe("agent MCP servers", () => {
  it("serves Claude Code tool, resource, and prompt requests", async () => {
    await exerciseServer(new ClaudeCodeMCPServer(tools));
  });

  it("serves Codex tool, resource, and prompt requests", async () => {
    await exerciseServer(new CodexMCPServer(tools));
  });
});
