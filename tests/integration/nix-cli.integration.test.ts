import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

let nixAvailable = false;

describe("Nix CLI Integration", () => {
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

  it.skipIf(!nixAvailable)("should evaluate nix expression", async () => {
    const result = await executor.eval({ expression: "1 + 1" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(2);
    }
  });

  it.skipIf(!nixAvailable)("should evaluate attribute set", async () => {
    const result = await executor.eval({ expression: "{ x = 1; y = 2; }.x" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBe(1);
    }
  });

  it.skipIf(!nixAvailable)("should handle eval errors", async () => {
    const result = await executor.eval({ expression: "abort \"test\"" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeDefined();
    }
  });

  it.skipIf(!nixAvailable)("should run nix search", async () => {
    const result = await executor.search({ query: "postgresql", limit: 5 });
    expect(result.success).toBe(true);
  });
});