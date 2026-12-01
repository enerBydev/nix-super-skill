import { describe, it, expect, beforeAll } from "vitest";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";
import { Tool, ToolResult, successResult, errorResult } from "../../src/core/types.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

let nixFlakeAvailable = false;

describe("New Project Pipeline E2E", () => {
  beforeAll(async () => {
    try {
      await execFileAsync("nix", ["flake", "init", "--help"], { timeout: 5000 });
      nixFlakeAvailable = true;
    } catch {
      nixFlakeAvailable = false;
    }
  });

  it.skipIf(!nixFlakeAvailable)("should execute new-project pipeline successfully", async () => {
    const skill = await createOpenCodeSkill();
    
    const pipelineRunTool = skill.tools.find((t) => t.name === "nix.pipeline.run");
    expect(pipelineRunTool).toBeDefined();

    const result = await pipelineRunTool!.execute({
      pipeline: "new-project",
      params: {
        language: "rust",
        projectName: "test-project",
        useNixosModule: false,
      },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.steps.length).toBeGreaterThan(0);
      const initStep = result.data.steps.find((s: any) => s.id === "init_flake");
      expect(initStep).toBeDefined();
    }
  });

  it.skipIf(!nixFlakeAvailable)("should fail pipeline with missing required parameter", async () => {
    const skill = await createOpenCodeSkill();
    
    const pipelineRunTool = skill.tools.find((t) => t.name === "nix.pipeline.run");
    expect(pipelineRunTool).toBeDefined();

    const result = await pipelineRunTool!.execute({
      pipeline: "new-project",
      params: {},
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("Missing required parameter");
    }
  });

  it.skipIf(!nixFlakeAvailable)("should execute migrate-shell pipeline", async () => {
    const skill = await createOpenCodeSkill();
    
    const pipelineRunTool = skill.tools.find((t) => t.name === "nix.pipeline.run");
    expect(pipelineRunTool).toBeDefined();

    const result = await pipelineRunTool!.execute({
      pipeline: "migrate-shell",
      params: {
        shellPath: "/tmp/test/shell.nix",
        targetDir: "/tmp/test/migrated",
      },
    });

    expect(result.success).toBe(true);
  });
});