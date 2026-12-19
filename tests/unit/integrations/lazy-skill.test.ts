import { describe, expect, it, vi } from "vitest";
import { createLazyOpenCodeSkill } from "../../../src/integrations/opencode/lazy-skill.js";
import type { OpenCodeSkillContext } from "../../../src/integrations/opencode/index.js";
import { successResult, type Tool } from "../../../src/core/types.js";

function fakeContext(): OpenCodeSkillContext {
  const tool: Tool = {
    name: "test.echo",
    description: "Echo",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => successResult("ok"),
  };
  return {
    tools: [tool],
    healthCheck: async () => ({ status: "ok" }),
    shutdown: vi.fn(async () => {}),
    preTool: async () => {},
    postTool: async () => {},
  };
}

describe("lazy OpenCode skill", () => {
  it("does not build the skill until the tools are requested", async () => {
    const context = fakeContext();
    const create = vi.fn(async () => context);
    const lazy = createLazyOpenCodeSkill({ create });

    expect(lazy.isInitialized()).toBe(false);
    expect(create).not.toHaveBeenCalled();

    expect(await lazy.tools()).toBe(context.tools);
    expect(lazy.isInitialized()).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("builds once for concurrent and repeated requests", async () => {
    const context = fakeContext();
    const create = vi.fn(async () => context);
    const lazy = createLazyOpenCodeSkill({ create });

    const [first, second] = await Promise.all([lazy.tools(), lazy.tools()]);
    await lazy.tools();

    expect(first).toBe(context.tools);
    expect(second).toBe(context.tools);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("is a no-op to shut down before the skill was built", async () => {
    const create = vi.fn(async () => fakeContext());
    const lazy = createLazyOpenCodeSkill({ create });

    await lazy.shutdown();

    expect(create).not.toHaveBeenCalled();
  });

  it("closes a built skill on shutdown", async () => {
    const context = fakeContext();
    const lazy = createLazyOpenCodeSkill({ create: async () => context });
    await lazy.tools();

    await lazy.shutdown();

    expect(context.shutdown).toHaveBeenCalledTimes(1);
  });

  it("retries a failed build and shuts nothing down", async () => {
    const context = fakeContext();
    const create = vi
      .fn()
      .mockRejectedValueOnce(new Error("store is locked"))
      .mockResolvedValueOnce(context);
    const lazy = createLazyOpenCodeSkill({ create });

    await expect(lazy.tools()).rejects.toThrow("store is locked");
    await lazy.shutdown();
    expect(context.shutdown).not.toHaveBeenCalled();

    expect(await lazy.tools()).toBe(context.tools);
    expect(create).toHaveBeenCalledTimes(2);
  });
});
