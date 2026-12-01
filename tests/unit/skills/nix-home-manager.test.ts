import { describe, it, expect } from "vitest";
import {
  createHmSwitchTool,
  createHmGenerateTool,
  createHmNewsTool,
} from "../../../src/skills/nix-home-manager/tools/index.js";

// Create index file for home-manager tools

describe("nix-home-manager tools", () => {
  it("should create hm.switch tool", () => {
    const tool = createHmSwitchTool();
    expect(tool.name).toBe("nix.hm.switch");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should create hm.generate tool", () => {
    const tool = createHmGenerateTool();
    expect(tool.name).toBe("nix.hm.generate");
    expect(tool.parameters.required).toContain("outputDir");
    expect(tool.parameters.required).toContain("username");
  });

  it("should create hm.news tool", () => {
    const tool = createHmNewsTool();
    expect(tool.name).toBe("nix.hm.news");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should generate home config successfully", async () => {
    const tool = createHmGenerateTool();
    const result = await tool.execute({
      outputDir: "/tmp/test-home",
      username: "alice",
      packages: ["firefox", "vim"],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.filePath).toContain("home.nix");
      expect(result.data.content).toContain("alice");
      expect(result.data.content).toContain("firefox");
    }
  });
});