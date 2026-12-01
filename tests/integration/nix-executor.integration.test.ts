import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

let nixAvailable = false;

describe("NixExecutor Integration", () => {
  let executor: NixExecutor;

  beforeAll(async () => {
    try {
      await execFileAsync("nix", ["--version"], { timeout: 5000 });
      nixAvailable = true;
    } catch {
      nixAvailable = false;
    }
  });

  beforeEach(() => {
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 60000,
    });
  });

  it.skipIf(!nixAvailable)("should evaluate 1 + 1 successfully", async () => {
    const result = await executor.eval({ expression: "1 + 1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(2);
    }
  });

  it.skipIf(!nixAvailable)("should evaluate a simple attribute set", async () => {
    const result = await executor.eval({ expression: "{ x = 1; y = 2; }.x" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(1);
    }
  });

  it.skipIf(!nixAvailable)("should handle eval errors gracefully", async () => {
    const result = await executor.eval({ expression: "abort \"test error\"" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeDefined();
    }
  });

  it("should return structured error for unknown command", async () => {
    const badExecutor = new NixExecutor({
      nixBinary: "nix-nonexistent",
      experimentalFeatures: [],
      sandbox: false,
      maxBuildTime: 10000,
    });
    const result = await badExecutor.doctor();
    expect(result.success).toBe(false);
  });
});