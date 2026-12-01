import { describe, it, expect } from "vitest";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

describe("Tool Latency Benchmarks", () => {
  it("should evaluate nix expression in under 500ms", async () => {
    const skill = await createOpenCodeSkill();
    const evalTool = skill.tools.find((t) => t.name === "nix.eval")!;

    const start = Date.now();
    await evalTool.execute({ expression: "1 + 1" });
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(500);
  }, 10000);

  it("should list flake templates in under 100ms", async () => {
    const skill = await createOpenCodeSkill();
    const templateTool = skill.tools.find((t) => t.name === "nix.flake.template")!;

    const start = Date.now();
    await templateTool.execute({ action: "list" });
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(100);
  }, 5000);

  it("should list pipelines in under 50ms", async () => {
    const skill = await createOpenCodeSkill();
    const listTool = skill.tools.find((t) => t.name === "nix.pipeline.list")!;

    const start = Date.now();
    await listTool.execute({});
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(50);
  }, 5000);
});