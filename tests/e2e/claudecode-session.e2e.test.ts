import { describe, it, expect } from "vitest";
import { createClaudeCodeIntegration } from "../../src/integrations/claudecode/index.js";

describe("Claude Code Session E2E", () => {
  it("should create integration with slash commands", () => {
    const integration = createClaudeCodeIntegration([]);
    expect(integration.slashCommands).toBeDefined();
    expect(integration.slashCommands.length).toBeGreaterThan(0);
  });

  it("should provide all slash commands", () => {
    const integration = createClaudeCodeIntegration([]);
    const commandNames = integration.slashCommands.map((c) => c.name);
    expect(commandNames).toContain("nix:eval");
    expect(commandNames).toContain("nix:build");
    expect(commandNames).toContain("nix:flake:init");
    expect(commandNames).toContain("nix:devenv:up");
    expect(commandNames).toContain("nix:knowledge:query");
    expect(commandNames).toContain("nix:pipeline:run");
  });

  it("should provide MCP server", () => {
    const integration = createClaudeCodeIntegration([]);
    expect(integration.mcpServer).not.toBeNull();
  });
});