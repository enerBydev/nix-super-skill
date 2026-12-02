import { describe, it, expect } from "vitest";
import {
  createNixEvalTool,
  createNixBuildTool,
  createNixRunTool,
  createNixSearchTool,
  createNixOptionTool,
  createNixDoctorTool,
} from "../../../src/skills/nix-core/tools/index.js";
import { ToolResult } from "../../../src/core/types.js";

describe("nix-core tools", () => {
  // Mock executor
  const mockExecutor = {
    eval: async () => ({ success: true, data: 42 }),
    build: async () => ({ success: true, data: "/nix/store/xxx" }),
    run: async () => ({ success: true, data: "output" }),
    search: async () => ({ success: true, data: {} }),
    option: async () => ({ success: true, data: {} }),
    doctor: async () => ({ success: true, data: {} }),
  };

  it("should create nix.eval tool", () => {
    const tool = createNixEvalTool(mockExecutor as any);
    expect(tool.name).toBe("nix.eval");
    expect(tool.description).toContain("Evaluate");
    expect(tool.parameters.required).toEqual([]);
    expect(tool.parameters.properties).toHaveProperty("expression");
    expect(tool.parameters.properties).toHaveProperty("file");
  });

  it("should create nix.build tool", () => {
    const tool = createNixBuildTool(mockExecutor as any);
    expect(tool.name).toBe("nix.build");
    expect(tool.parameters.required).toContain("path");
  });

  it("should create nix.run tool", () => {
    const tool = createNixRunTool(mockExecutor as any);
    expect(tool.name).toBe("nix.run");
    expect(tool.parameters.required).toContain("package");
  });

  it("should create nix.search tool", () => {
    const tool = createNixSearchTool(mockExecutor as any);
    expect(tool.name).toBe("nix.search");
    expect(tool.parameters.required).toContain("query");
  });

  it("should create nix.option tool", () => {
    const tool = createNixOptionTool(mockExecutor as any);
    expect(tool.name).toBe("nix.option");
    expect(tool.parameters.required).toContain("pattern");
  });

  it("should create nix.doctor tool", () => {
    const tool = createNixDoctorTool(mockExecutor as any);
    expect(tool.name).toBe("nix.doctor");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should execute nix.eval tool successfully", async () => {
    const tool = createNixEvalTool(mockExecutor as any);
    const result: ToolResult = await tool.execute({ expression: "1 + 1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(42);
    }
  });
});