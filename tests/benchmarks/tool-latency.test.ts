import { describe, it, expect } from "vitest";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

// Measure steady-state latency: the first call absorbs process/model startup,
// then the median of three samples must still satisfy the original threshold.
async function medianDuration(run: () => Promise<unknown>, samples = 3): Promise<number> {
  await run();
  const durations: number[] = [];
  for (let index = 0; index < samples; index += 1) {
    const start = performance.now();
    await run();
    durations.push(performance.now() - start);
  }
  durations.sort((left, right) => left - right);
  return durations[Math.floor(durations.length / 2)]!;
}

describe("Tool Latency Benchmarks", () => {
  it("should evaluate nix expression in under 500ms", async () => {
    const skill = await createOpenCodeSkill();
    const evalTool = skill.tools.find((t) => t.name === "nix.eval")!;

    expect(await medianDuration(() => evalTool.execute({ expression: "1 + 1" }))).toBeLessThan(500);
  }, 15000);

  it("should list flake templates in under 100ms", async () => {
    const skill = await createOpenCodeSkill();
    const templateTool = skill.tools.find((t) => t.name === "nix.flake.template")!;

    expect(await medianDuration(() => templateTool.execute({ action: "list" }))).toBeLessThan(100);
  }, 10000);

  it("should list pipelines in under 50ms", async () => {
    const skill = await createOpenCodeSkill();
    const listTool = skill.tools.find((t) => t.name === "nix.pipeline.list")!;

    expect(await medianDuration(() => listTool.execute({}))).toBeLessThan(50);
  }, 10000);
});