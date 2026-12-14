import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentProtocol } from "../../src/core/agent-protocol.js";
import { createMcpServer } from "../../src/integrations/mcp-conformance.js";
import {
  NIX_KNOWLEDGE_PROMPT,
  NIX_WORKFLOW_PROMPT,
  SKILL_MD_URI,
  USAGE_MD_URI,
  registerMcpCatalog,
} from "../../src/integrations/mcp-catalog.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function connect(packageRoot?: string): Promise<{ client: Client; close: () => Promise<void> }> {
  const protocol = new AgentProtocol();
  registerMcpCatalog(protocol, packageRoot === undefined ? {} : { packageRoot });
  const server = createMcpServer(protocol);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "prompt-resources", version: "1.0.0" }, { capabilities: {} });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await serverTransport.close();
    },
  };
}

describe("MCP prompts and resources through the SDK client", () => {
  it("lists and renders the prompts, validating arguments and unknown names", async () => {
    const { client, close } = await connect();
    try {
      const listed = await client.listPrompts();
      expect(listed.prompts.map((prompt) => prompt.name)).toEqual([NIX_WORKFLOW_PROMPT, NIX_KNOWLEDGE_PROMPT]);
      expect(listed.prompts[0]?.arguments).toEqual([
        { name: "task", description: "The Nix task to perform", required: true },
      ]);

      const rendered = await client.getPrompt({
        name: NIX_WORKFLOW_PROMPT,
        arguments: { task: "build the dev shell" },
      });
      expect(rendered.messages[0]).toMatchObject({
        role: "user",
        content: { type: "text", text: expect.stringContaining("build the dev shell") },
      });

      await expect(client.getPrompt({ name: NIX_WORKFLOW_PROMPT, arguments: {} })).rejects.toThrow(
        /Missing prompt argument: task/
      );
      await expect(client.getPrompt({ name: "missing" })).rejects.toThrow(/Prompt not found: missing/);
    } finally {
      await close();
    }
  });

  it("lists the skill resources and reports unknown or missing files", async () => {
    const missingRoot = mkdtempSync(join(tmpdir(), "mcp-catalog-missing-"));
    tempDirs.push(missingRoot);
    const { client, close } = await connect(missingRoot);
    try {
      const listed = await client.listResources();
      expect(listed.resources.map((resource) => resource.uri)).toEqual([SKILL_MD_URI, USAGE_MD_URI]);

      await expect(client.readResource({ uri: SKILL_MD_URI })).rejects.toThrow(
        /Resource file not found: skill:\/\/nix-super-skill\/SKILL\.md/
      );
      await expect(client.readResource({ uri: USAGE_MD_URI })).rejects.toThrow(/Resource file not found/);
      await expect(client.readResource({ uri: "skill://nix-super-skill/missing.md" })).rejects.toThrow(
        /Resource not found: skill:\/\/nix-super-skill\/missing\.md/
      );
    } finally {
      await close();
    }
  });
});
