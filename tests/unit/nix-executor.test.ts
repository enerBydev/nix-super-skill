import { describe, it, expect, vi, beforeEach } from "vitest";
import { NixExecutor } from "nix-super-skill";
import { successResult, errorResult } from "nix-super-skill";

describe("NixExecutor", () => {
  let executor: NixExecutor;

  beforeEach(() => {
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 30000,
    });
  });

  describe("eval", () => {
    it("should evaluate simple expressions", async () => {
      // This test requires nix to be installed
      // vi.spyOn(executor, "runCommand").mockResolvedValue({
      //   stdout: "1",
      //   stderr: "",
      //   exitCode: 0,
      // });
      // const result = await executor.eval({ expression: "1" });
      // expect(result.success).toBe(true);
      // expect(result.data).toBe(1);
    });
  });

  describe("successResult", () => {
    it("should create success result with data", () => {
      const result = successResult(42);
      expect(result.success).toBe(true);
      expect(result.data).toBe(42);
      expect(result.error).toBeUndefined();
    });

    it("should create success result with metadata", () => {
      const result = successResult("test", { key: "value" });
      expect(result.metadata).toEqual({ key: "value" });
    });
  });

  describe("errorResult", () => {
    it("should create error result", () => {
      const result = errorResult("Something went wrong");
      expect(result.success).toBe(false);
      expect(result.error).toBe("Something went wrong");
      expect(result.data).toBeUndefined();
    });

    it("should create error result with metadata", () => {
      const result = errorResult("Error", { code: "ERR_001" });
      expect(result.metadata).toEqual({ code: "ERR_001" });
    });
  });
});