import { describe, expect, it } from "vitest";
import { AgentProtocol, DEFAULT_MAX_ARGUMENT_BYTES } from "../../../src/core/agent-protocol.js";
import { successResult, type Tool } from "../../../src/core/types.js";

function echoTool(executed: { count: number }): Tool {
  return {
    name: "test.echo",
    description: "Echo a value",
    parameters: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: true,
    },
    execute: async (params) => {
      executed.count += 1;
      return successResult(params);
    },
  };
}

describe("AgentProtocol argument size guard", () => {
  it("keeps normal calls unchanged", async () => {
    const executed = { count: 0 };
    const protocol = new AgentProtocol([echoTool(executed)]);
    const result = await protocol.callTool("test.echo", { value: "hello" });
    expect(result.success).toBe(true);
    expect(executed.count).toBe(1);
  });

  it("rejects oversized arguments before validation or execution", async () => {
    const executed = { count: 0 };
    const protocol = new AgentProtocol([echoTool(executed)], { maxArgumentBytes: 1024 });
    const result = await protocol.callTool("test.echo", { value: "x".repeat(4096) });
    expect(result.success).toBe(false);
    expect(result.error).toContain("exceeding the 1024 byte limit");
    expect(result.metadata?.["code"]).toBe("INVALID_ARGUMENTS");
    expect(executed.count).toBe(0);
  });

  it("defaults to a multi-megabyte bound", () => {
    expect(DEFAULT_MAX_ARGUMENT_BYTES).toBeGreaterThanOrEqual(1024 * 1024);
  });
});
