import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

describe("OpenCode Integration", () => {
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
    expect(toolNames).toContain("nix.nixos.module.gen");
    expect(toolNames).toContain("nix.hm.switch");
  });

  it("should provide health check", async () => {
    const skill = await createOpenCodeSkill();
    const health = await skill.healthCheck();
    expect(health.status).toBeDefined();
    expect(["healthy", "degraded", "unhealthy"]).toContain(health.status);
  });

  it("should provide preTool and postTool hooks", async () => {
    const skill = await createOpenCodeSkill();
    expect(skill.preTool).toBeDefined();
    expect(skill.postTool).toBeDefined();
  });

  it("should provide shutdown function", async () => {
    const skill = await createOpenCodeSkill();
    expect(skill.shutdown).toBeDefined();
    await skill.shutdown();
  });

  it("should execute nix.eval tool", async () => {
    const skill = await createOpenCodeSkill();
    const evalTool = skill.tools.find((t) => t.name === "nix.eval");
    expect(evalTool).toBeDefined();

    if (evalTool) {
      const result = await evalTool.execute({ expression: "40 + 2" });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe(42);
      }
    }
  });

  it("should execute pipeline steps with registered tools", async () => {
    const skill = await createOpenCodeSkill();
    const dir = await mkdtemp(join(tmpdir(), "nix-pipeline-"));
    try {
      await writeFile(join(dir, "flake.nix"), "{ inputs = { nixpkgs = null; }; outputs = { self }: {}; }");
      const pipelineTool = skill.tools.find((tool) => tool.name === "nix.pipeline.run");
      expect(pipelineTool).toBeDefined();
      const result = await pipelineTool!.execute({
        pipeline: "debug-build",
        params: { buildPath: dir, errorLog: "example error" },
      });
      expect(result.success).toBe(true);
    } finally {
      await skill.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("should generate a module through the YAML pipeline", async () => {
    const skill = await createOpenCodeSkill();
    const dir = await mkdtemp(join(tmpdir(), "nix-module-pipeline-"));
    try {
      const pipelineTool = skill.tools.find((tool) => tool.name === "nix.pipeline.run");
      const result = await pipelineTool!.execute({
        pipeline: "generate-module",
        params: { moduleType: "nixos", moduleName: "demo", outputDir: dir },
      });
      expect(result.success).toBe(true);
      expect(await readFile(join(dir, "demo.nix"), "utf8")).toContain("demo");
    } finally {
      await skill.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("should list available templates", async () => {
    const skill = await createOpenCodeSkill();
    const templateTool = skill.tools.find((t) => t.name === "nix.flake.template");
    expect(templateTool).toBeDefined();

    if (templateTool) {
      const result = await templateTool.execute({ action: "list" });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.templates).toBeDefined();
        expect(result.data.templates.length).toBeGreaterThan(0);
      }
    }
  });
});