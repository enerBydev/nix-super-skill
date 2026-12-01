import { describe, it, expect } from "vitest";
import {
  createDevenvUpTool,
  createDevenvShellTool,
  createDevenvGenerateTool,
  createDevenvValidateTool,
  createDevenvExportTool,
} from "../../../src/skills/nix-devenv/tools/index.js";

// Create index file for devenv tools

describe("nix-devenv tools", () => {
  const mockExecutor = {
    run: async () => ({ success: true, data: "running" }),
  };

  it("should create devenv.up tool", () => {
    const tool = createDevenvUpTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.up");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.shell tool", () => {
    const tool = createDevenvShellTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.shell");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.generate tool", () => {
    const tool = createDevenvGenerateTool();
    expect(tool.name).toBe("nix.devenv.generate");
    expect(tool.parameters.required).toContain("projectDir");
    expect(tool.parameters.required).toContain("language");
  });

  it("should create devenv.validate tool", () => {
    const tool = createDevenvValidateTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.validate");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.export tool", () => {
    const tool = createDevenvExportTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.export");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should generate devenv.yaml successfully", async () => {
    const tool = createDevenvGenerateTool();
    const result = await tool.execute({
      projectDir: "/tmp/test",
      language: "rust",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.path).toBe("/tmp/test/devenv.yaml");
      expect(result.data.content).toContain("rust");
    }
  });
});