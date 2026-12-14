import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, StdioServerParameters } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const fixture = resolve(root, "tests/fixtures/mcp-stdio-server.mjs");

async function withClient(params: StdioServerParameters, run: (client: Client) => Promise<void>): Promise<void> {
  const transport = new StdioClientTransport(params);
  const client = new Client({ name: "e2e-client", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  try {
    await run(client);
  } finally {
    await client.close();
  }
}

describe("MCP stdio clients", () => {
  it.each(["generic", "claudecode", "codex"])("lists and calls tools over real stdio for %s", async (kind) => {
    await withClient({
      command: process.execPath,
      args: [fixture],
      env: { ...process.env, SERVER_KIND: kind } as Record<string, string>,
      cwd: root,
      stderr: "pipe",
    }, async (client) => {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain("test.echo");
      const result = await client.callTool({ name: "test.echo", arguments: { value: "hello" } });
      expect(result.content).toEqual([{ type: "text", text: JSON.stringify({ value: "hello" }) }]);
    });
  });

  it("lists and reads MCP prompts and resources through the packaged CLI", async () => {
    await withClient({
      command: process.execPath,
      args: [resolve(root, "dist/cli.js"), "mcp"],
      cwd: root,
      stderr: "pipe",
    }, async (client) => {
      const prompts = await client.listPrompts();
      expect(prompts.prompts.map((prompt) => prompt.name)).toEqual(["nix-workflow", "nix-knowledge"]);
      const rendered = await client.getPrompt({ name: "nix-workflow", arguments: { task: "list flake outputs" } });
      expect(JSON.stringify(rendered.messages)).toContain("list flake outputs");

      const resources = await client.listResources();
      expect(resources.resources.map((resource) => resource.uri)).toEqual([
        "skill://nix-super-skill/SKILL.md",
        "skill://nix-super-skill/USAGE.md",
      ]);
      const usage = await client.readResource({ uri: "skill://nix-super-skill/USAGE.md" });
      expect(usage.contents[0]).toMatchObject({
        uri: "skill://nix-super-skill/USAGE.md",
        text: expect.stringContaining("# Agent Usage Contract"),
      });
    });
  });

  it("executes OpenCode nix.eval through the packaged CLI over stdio", async () => {
    await withClient({
      command: process.execPath,
      args: [resolve(root, "dist/cli.js"), "mcp"],
      cwd: root,
      stderr: "pipe",
    }, async (client) => {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name)).toContain("nix.eval");
      const result = await client.callTool({ name: "nix.eval", arguments: { expression: "1 + 1" } });
      expect(result.content).toEqual([{ type: "text", text: "2" }]);
    });
  });
});
