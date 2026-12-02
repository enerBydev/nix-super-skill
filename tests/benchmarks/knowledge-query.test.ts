import { describe, it, expect } from "vitest";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

describe("Knowledge Query Benchmarks", () => {
  it("should query knowledge graph in under 1s", async () => {
    const skill = await createOpenCodeSkill();
    const queryTool = skill.tools.find((t) => t.name === "nix.knowledge.query")!;

    const start = Date.now();
    await queryTool.execute({ question: "How to configure PostgreSQL?" });
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(1000);
  }, 10000);

  it("should find examples in under 2s", async () => {
    const skill = await createOpenCodeSkill();
    const exampleTool = skill.tools.find((t) => t.name === "nix.knowledge.example")!;

    const start = Date.now();
    await exampleTool.execute({ package: "postgresql" });
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(2000);
  }, 10000);
});