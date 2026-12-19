import { describe, it, expect, vi } from "vitest";
import {
  createNixEvalTool,
  createNixBuildTool,
  createNixRunTool,
  createNixSearchTool,
  createNixOptionTool,
  createNixDoctorTool,
} from "../../../src/skills/nix-core/tools/index.js";
import { errorResult, successResult, ToolResult } from "../../../src/core/types.js";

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
    expect(tool.parameters.properties).toHaveProperty("timeoutMs");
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

describe("nix-core tool execution", () => {
  function executorSpies() {
    return {
      eval: vi.fn().mockResolvedValue(successResult("eval")),
      build: vi.fn().mockResolvedValue(successResult("/nix/store/out")),
      run: vi.fn().mockResolvedValue(successResult("ran")),
      search: vi.fn().mockResolvedValue(successResult(["hello"])),
      option: vi.fn().mockResolvedValue(successResult("option")),
      doctor: vi.fn().mockResolvedValue(successResult({ nix: "ok" })),
    };
  }

  it("forwards eval parameters to the executor", async () => {
    const executor = executorSpies();
    const params = { expression: "1 + 1", strict: false, json: true };
    const result = await createNixEvalTool(executor as any).execute(params);
    expect(executor.eval).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult("eval"));
  });

  it("forwards build parameters to the executor", async () => {
    const executor = executorSpies();
    const params = { path: "nixpkgs#hello", outputs: ["out", "dev"], noLink: true };
    const result = await createNixBuildTool(executor as any).execute(params);
    expect(executor.build).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult("/nix/store/out"));
  });

  it("forwards run package and args to the executor", async () => {
    const executor = executorSpies();
    const result = await createNixRunTool(executor as any).execute({ package: "nixpkgs#hello", args: ["--version"] });
    expect(executor.run).toHaveBeenCalledWith("nixpkgs#hello", ["--version"]);
    expect(result).toEqual(successResult("ran"));
  });

  it("forwards search parameters to the executor", async () => {
    const executor = executorSpies();
    const params = { query: "hello", type: "packages", limit: 5 };
    const result = await createNixSearchTool(executor as any).execute(params);
    expect(executor.search).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult(["hello"]));
  });

  it("forwards option parameters to the executor", async () => {
    const executor = executorSpies();
    const params = { pattern: "services.nginx.enable", exact: true, showDefault: false };
    const result = await createNixOptionTool(executor as any).execute(params);
    expect(executor.option).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult("option"));
  });

  it("runs doctor diagnostics and propagates failures", async () => {
    const executor = executorSpies();
    const doctor = createNixDoctorTool(executor as any);
    expect(await doctor.execute({})).toEqual(successResult({ nix: "ok" }));
    expect(executor.doctor).toHaveBeenCalledTimes(1);

    executor.eval.mockResolvedValueOnce(errorResult("eval failed"));
    expect(await createNixEvalTool(executor as any).execute({})).toEqual(errorResult("eval failed"));
  });
});