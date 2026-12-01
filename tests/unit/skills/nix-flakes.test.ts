import { describe, it, expect } from "vitest";
import {
  createFlakeInitTool,
  createFlakeShowTool,
  createFlakeCheckTool,
  createFlakeUpdateTool,
  createFlakeTemplateTool,
  createFlakeLockTool,
} from "../../../src/skills/nix-flakes/tools/index.js";

// Create index file for flakes tools

describe("nix-flakes tools", () => {
  const mockExecutor = {
    flakeInit: async () => ({ success: true, data: "initialized" }),
    flakeShow: async () => ({ success: true, data: {} }),
    flakeCheck: async () => ({ success: true, data: {} }),
    flakeUpdate: async () => ({ success: true, data: {} }),
  };

  it("should create flake.init tool", () => {
    const tool = createFlakeInitTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.init");
    expect(tool.parameters.required).toContain("template");
    expect(tool.parameters.required).toContain("targetDir");
  });

  it("should create flake.show tool", () => {
    const tool = createFlakeShowTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.show");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.check tool", () => {
    const tool = createFlakeCheckTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.check");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.update tool", () => {
    const tool = createFlakeUpdateTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.update");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.template tool", () => {
    const tool = createFlakeTemplateTool();
    expect(tool.name).toBe("nix.flake.template");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should create flake.lock tool", () => {
    const tool = createFlakeLockTool();
    expect(tool.name).toBe("nix.flake.lock");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should list templates", async () => {
    const tool = createFlakeTemplateTool();
    const result = await tool.execute({ action: "list" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.templates).toBeDefined();
      expect(result.data.templates.length).toBeGreaterThan(0);
    }
  });
});