import { describe, it, expect } from "vitest";
import { createCodexIntegration } from "../../src/integrations/codex/index.js";

describe("Codex Session E2E", () => {
  it("should create integration with MCP server", () => {
    const integration = createCodexIntegration([]);
    expect(integration.mcpServer).not.toBeNull();
  });
});