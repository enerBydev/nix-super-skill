import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentProtocol } from "../../../src/core/agent-protocol.js";
import { successResult, Tool } from "../../../src/core/types.js";

describe("AgentProtocol argument validation", () => {
  const execute = vi.fn(async (params: Record<string, unknown>) => successResult(params));
  let protocol: AgentProtocol;

  beforeEach(() => {
    execute.mockClear();
    const tool: Tool = {
      name: "test.tool",
      description: "Test schema validation",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1 },
          count: { type: "integer", minimum: 1, default: 1 },
          mode: { type: "string", enum: ["read", "write"] },
        },
        required: ["name"],
        additionalProperties: false,
      },
      execute,
    };
    protocol = new AgentProtocol([tool]);
  });

  it("rejects missing required properties without executing the tool", async () => {
    const result = await protocol.callTool("test.tool", {});
    expect(result.success).toBe(false);
    expect(result.metadata).toMatchObject({ code: "INVALID_ARGUMENTS" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects wrong types and unknown properties", async () => {
    expect((await protocol.callTool("test.tool", { name: 42 })).success).toBe(false);
    expect((await protocol.callTool("test.tool", { name: "valid", extra: true })).success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("rejects values outside enums and numeric bounds", async () => {
    expect((await protocol.callTool("test.tool", { name: "valid", mode: "delete" })).success).toBe(false);
    expect((await protocol.callTool("test.tool", { name: "valid", count: 0 })).success).toBe(false);
    expect(execute).not.toHaveBeenCalled();
  });

  it("applies schema defaults and executes valid input", async () => {
    const result = await protocol.callTool("test.tool", { name: "valid", mode: "read" });
    expect(result.success).toBe(true);
    expect(execute).toHaveBeenCalledWith({ name: "valid", mode: "read", count: 1 });
  });

  it("returns a stable error for unknown tools", async () => {
    const result = await protocol.callTool("missing.tool", {});
    expect(result).toMatchObject({ success: false, error: "Tool not found: missing.tool" });
  });

  it("returns registered resource content instead of a placeholder", async () => {
    const protocol = new AgentProtocol();
    protocol.registerResource({ uri: "nix://option/example", name: "Example", text: "services.example.enable = true;" });
    await expect(protocol.readResource("nix://option/example")).resolves.toEqual({
      contents: [{ uri: "nix://option/example", text: "services.example.enable = true;" }],
    });
  });

  it("reads lazily loaded resource content and propagates its errors", async () => {
    const protocol = new AgentProtocol();
    protocol.registerResource({ uri: "skill://x/a.md", name: "a", read: async () => "lazy content" });
    await expect(protocol.readResource("skill://x/a.md")).resolves.toEqual({
      contents: [{ uri: "skill://x/a.md", text: "lazy content" }],
    });

    protocol.registerResource({
      uri: "skill://x/b.md",
      name: "b",
      read: async () => {
        throw new Error("Resource file not found: skill://x/b.md");
      },
    });
    await expect(protocol.readResource("skill://x/b.md")).rejects.toThrow("Resource file not found");

    protocol.registerResource({ uri: "skill://x/empty", name: "empty" });
    await expect(protocol.readResource("skill://x/empty")).rejects.toThrow("Resource has no text content");
  });

  it("renders prompt arguments with MCP text content", async () => {
    const protocol = new AgentProtocol();
    protocol.registerPrompt({
      name: "debug",
      description: "Debug a derivation",
      template: "Debug {{name}} in {{file}}",
      arguments: [
        { name: "name", description: "Derivation", required: true },
        { name: "file", description: "File", required: true },
      ],
    });
    await expect(protocol.getPrompt("debug", { name: "hello", file: "default.nix" })).resolves.toEqual({
      messages: [{ role: "user", content: { type: "text", text: "Debug hello in default.nix" } }],
    });
    await expect(protocol.getPrompt("debug", {})).rejects.toThrow("Missing prompt argument");
  });
});

describe("AgentProtocol lazy tools", () => {
  const tool: Tool = {
    name: "test.lazy",
    description: "Lazily provided tool",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => successResult("lazy"),
  };

  it("registers loadTools exactly once on first ensureTools", async () => {
    const loadTools = vi.fn(async () => [tool]);
    const protocol = new AgentProtocol([], { loadTools });
    expect(protocol.listTools()).toEqual([]);

    await protocol.ensureTools();
    await protocol.ensureTools();

    expect(loadTools).toHaveBeenCalledTimes(1);
    expect(protocol.listTools().map((entry) => entry.name)).toEqual(["test.lazy"]);
    await expect(protocol.callTool("test.lazy", {})).resolves.toMatchObject({ success: true });
  });

  it("retries after a failed load instead of caching the failure", async () => {
    const loadTools = vi
      .fn()
      .mockRejectedValueOnce(new Error("store is locked"))
      .mockResolvedValueOnce([tool]);
    const protocol = new AgentProtocol([], { loadTools });

    await expect(protocol.ensureTools()).rejects.toThrow("store is locked");
    await protocol.ensureTools();

    expect(loadTools).toHaveBeenCalledTimes(2);
    expect(protocol.listTools().map((entry) => entry.name)).toEqual(["test.lazy"]);
  });

  it("is a no-op without a lazy source", async () => {
    const protocol = new AgentProtocol([tool]);
    await protocol.ensureTools();
    expect(protocol.listTools().map((entry) => entry.name)).toEqual(["test.lazy"]);
  });
});
