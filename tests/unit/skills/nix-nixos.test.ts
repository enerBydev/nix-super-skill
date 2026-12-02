import { describe, it, expect } from "vitest";
import {
  createNixosRebuildTool,
  createNixosOptionTool,
  createNixosModuleGenTool,
  createNixosHardwareTool,
  createNixosTestTool,
} from "../../../src/skills/nix-nixos/tools/index.js";

// Create index file for nixos tools

describe("nix-nixos tools", () => {
  it("should create nixos.rebuild tool", () => {
    const tool = createNixosRebuildTool();
    expect(tool.name).toBe("nix.nixos.rebuild");
    expect(tool.parameters.required).toContain("action");
  });

  it("should create nixos.option tool", () => {
    const tool = createNixosOptionTool();
    expect(tool.name).toBe("nix.nixos.option");
    expect(tool.parameters.required).toContain("pattern");
  });

  it("should create nixos.module.gen tool", () => {
    const tool = createNixosModuleGenTool();
    expect(tool.name).toBe("nix.nixos.module.gen");
    expect(tool.parameters.required).toContain("moduleName");
    expect(tool.parameters.required).toContain("outputDir");
  });

  it("should create nixos.hardware tool", () => {
    const tool = createNixosHardwareTool();
    expect(tool.name).toBe("nix.nixos.hardware");
    expect(tool.parameters.required).toContain("outputPath");
  });

  it("should create nixos.test tool", () => {
    const tool = createNixosTestTool();
    expect(tool.name).toBe("nix.nixos.test");
    expect(tool.parameters.required).toContain("config");
  });

  it("should generate nixos module successfully", async () => {
    const tool = createNixosModuleGenTool();
    const result = await tool.execute({
      moduleName: "my-service",
      outputDir: "/tmp/test-modules",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.filePath).toContain("my-service.nix");
      expect(result.data.content).toContain("my-service");
    }
  });
});