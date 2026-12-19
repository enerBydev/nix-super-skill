import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  CLAUDE_ALLOWED_TOOLS_GLOB,
  CLAUDE_COMMAND_MARKER,
  CLAUDE_SLASH_COMMANDS,
  claudeCommandFileName,
  claudeMcpToolName,
  getSlashCommand,
  listSlashCommands,
  renderClaudeCommand,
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

function frontmatter(markdown: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(markdown);
  expect(match).not.toBeNull();
  return parseYaml(match![1]!) as Record<string, unknown>;
}

describe("Claude Code command files", () => {
  it("maps catalog names to valid command file names", () => {
    expect(claudeCommandFileName("nix:eval")).toBe("nix-eval.md");
    expect(claudeCommandFileName("nix:flake:init")).toBe("nix-flake-init.md");
    for (const command of CLAUDE_SLASH_COMMANDS) {
      expect(claudeCommandFileName(command.name)).toMatch(/^[a-z0-9-]+\.md$/);
    }
  });

  it("names the exact MCP tool with the mcp__<server>__<tool> form", () => {
    expect(claudeMcpToolName("nix.eval")).toBe("mcp__nix-super-skill__nix.eval");
    expect(claudeMcpToolName("nix.flake.init")).toBe("mcp__nix-super-skill__nix.flake.init");
  });

  it("renders valid frontmatter and a tool-first body for every catalog entry", () => {
    for (const command of CLAUDE_SLASH_COMMANDS) {
      const markdown = renderClaudeCommand(command);
      expect(markdown).toContain(CLAUDE_COMMAND_MARKER);
      expect(markdown).toContain("$ARGUMENTS");
      expect(markdown).toContain(command.handler);
      expect(markdown).toContain(claudeMcpToolName(command.handler.replaceAll(".", "_")));
      const meta = frontmatter(markdown);
      expect(meta["description"]).toBe(command.description);
      if (Object.keys(command.params ?? {}).length > 0) {
        expect(String(meta["argument-hint"])).toContain("[");
      }
    }
  });

  it("pre-approves only read-only tools, with a spelling-agnostic glob", () => {
    const evalMeta = frontmatter(renderClaudeCommand(getSlashCommand("nix:eval")!));
    expect(evalMeta["allowed-tools"]).toBe(CLAUDE_ALLOWED_TOOLS_GLOB);
    expect(evalMeta["argument-hint"]).toBe("[expression] [file] [strict]");
    // One spelling was never verified, so allowed-tools must not pin either.
    expect(String(evalMeta["allowed-tools"])).toMatch(/\*$/);
    expect(CLAUDE_ALLOWED_TOOLS_GLOB).not.toMatch(/\.(eval|build)$/);
    expect(CLAUDE_ALLOWED_TOOLS_GLOB).not.toMatch(/_eval$/);

    const build = renderClaudeCommand(getSlashCommand("nix:build")!);
    expect(frontmatter(build)["allowed-tools"]).toBeUndefined();
    expect(build).toContain("nix.build");
    expect(build).toContain("USAGE.md");
    expect(build).toContain("mutating");
  });

  it("tells the agent both callable spellings are possible and neither is verified", () => {
    const markdown = renderClaudeCommand(getSlashCommand("nix:eval")!);
    expect(markdown).toContain("mcp__nix-super-skill__<tool>");
    expect(markdown).toContain("nix.eval");
    expect(markdown).toContain("mcp__nix-super-skill__nix_eval");
    expect(markdown).toContain("may be normalized");
    expect(markdown).toContain("/mcp");
  });

  it("keeps the SKILL.md host table unverified and policy-compatible", () => {
    const skill = readFileSync(".opencode/skills/nix-super-skill/SKILL.md", "utf8");
    const row = skill.split("\n").find((line) => line.startsWith("| Claude Code |"));
    expect(row).toBeDefined();
    // The repository policy requires the underscored name and "expected".
    expect(row).toContain("mcp__nix-super-skill__nix_eval");
    expect(row).toMatch(/expected/i);
    // It must also record that the dotted form is possible.
    expect(row).toContain("mcp__nix-super-skill__nix.eval");
  });
});
