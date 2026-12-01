import { describe, it, expect } from "vitest";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

describe("OpenCode Session E2E", () => {
  it("should initialize skill and provide tools", async () => {
    const skill = await createOpenCodeSkill();
    
    expect(skill.tools).toBeDefined();
    expect(skill.tools.length).toBeGreaterThan(0);
    
    const toolNames = skill.tools.map((t) => t.name);
    expect(toolNames).toContain("nix.eval");
    expect(toolNames).toContain("nix.build");
    expect(toolNames).toContain("nix.flake.init");
    expect(toolNames).toContain("nix.devenv.up");
    expect(toolNames).toContain("nix.knowledge.query");
    expect(toolNames).toContain("nix.pipeline.run");
  });

  it("should execute nix.eval tool successfully", async () => {
    const skill = await createOpenCodeSkill();
    
    const evalTool = skill.tools.find((t) => t.name === "nix.eval");
    expect(evalTool).toBeDefined();
    
    const result = await evalTool!.execute({ expression: "40 + 2" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(42);
    }
  });

  it("should execute nix.flake.template list action", async () => {
    const skill = await createOpenCodeSkill();
    
    const templateTool = skill.tools.find((t) => t.name === "nix.flake.template");
    expect(templateTool).toBeDefined();
    
    const result = await templateTool!.execute({ action: "list" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.templates).toBeDefined();
      expect(result.data.templates.length).toBeGreaterThan(0);
    }
  });

  it("should execute nix.pipeline.list tool", async () => {
    const skill = await createOpenCodeSkill();
    
    const listTool = skill.tools.find((t) => t.name === "nix.pipeline.list");
    expect(listTool).toBeDefined();
    
    const result = await listTool!.execute({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.pipelines).toContain("new-project");
      expect(result.data.pipelines).toContain("migrate-shell");
      expect(result.data.pipelines).toContain("debug-build");
    }
  });

  it("should provide health check", async () => {
    const skill = await createOpenCodeSkill();
    
    const health = await skill.healthCheck();
    expect(health.status).toBeDefined();
    expect(["healthy", "degraded", "unhealthy"]).toContain(health.status);
  });
});