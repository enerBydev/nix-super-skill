import { describe, it, expect } from "vitest";
import {
  CLAUDE_SLASH_COMMANDS,
  getSlashCommand,
  listSlashCommands,
  type SlashCommand,
} from "../../../src/integrations/claudecode/slash-commands.js";
import { CLAUDE_SLASH_COMMANDS as CLAUDE_COMMAND_SUMMARIES } from "../../../src/integrations/claudecode/mcp-server.js";
import { createClaudeCodeIntegration, ClaudeCodeMCPServer } from "../../../src/integrations/claudecode/index.js";

describe("Claude Code slash command registry", () => {
  it("exposes a unique, non-empty command for every advertised handler", () => {
    expect(CLAUDE_SLASH_COMMANDS.length).toBeGreaterThan(0);
    const names = CLAUDE_SLASH_COMMANDS.map((command) => command.name);
    expect(new Set(names).size).toBe(names.length);

    for (const command of CLAUDE_SLASH_COMMANDS) {
      expect(command.description.length).toBeGreaterThan(0);
      expect(command.handler).toMatch(/^nix\./);
      for (const [param, schema] of Object.entries(command.params ?? {})) {
        expect(param.length).toBeGreaterThan(0);
        expect(["string", "boolean", "number", "array", "object"]).toContain(schema.type);
      }
    }
  });

  it("keeps the MCP summary map in sync with the slash command registry", () => {
    expect(Object.keys(CLAUDE_COMMAND_SUMMARIES).sort()).toEqual(
      CLAUDE_SLASH_COMMANDS.map((command) => command.name).sort(),
    );
    for (const command of CLAUDE_SLASH_COMMANDS) {
      expect(CLAUDE_COMMAND_SUMMARIES[command.name]?.length).toBeGreaterThan(0);
    }
  });

  it("looks commands up by name", () => {
    const evalCommand = getSlashCommand("nix:eval");
    expect(evalCommand).toMatchObject({ handler: "nix.eval" });
    expect(evalCommand?.params?.["expression"]).toMatchObject({ type: "string", required: true });
    expect(getSlashCommand("nix:missing")).toBeUndefined();
  });

  it("lists the same command objects returned by lookup", () => {
    const listed: SlashCommand[] = listSlashCommands();
    expect(listed).toBe(CLAUDE_SLASH_COMMANDS);
    expect(listed.find((command) => command.name === "nix:pipeline:run")).toBe(
      getSlashCommand("nix:pipeline:run"),
    );
  });

  it("builds the integration with the MCP server and slash commands", () => {
    const integration = createClaudeCodeIntegration([]);
    expect(integration.mcpServer).toBeInstanceOf(ClaudeCodeMCPServer);
    expect(integration.slashCommands).toBe(CLAUDE_SLASH_COMMANDS);
  });
});
