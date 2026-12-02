import { describe, it, expect, beforeEach } from "vitest";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { spawnSync } from "child_process";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

describe("Nix CLI Integration", () => {
  let executor: NixExecutor;

  beforeEach(() => {
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 120000,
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
  }, 120000);
});