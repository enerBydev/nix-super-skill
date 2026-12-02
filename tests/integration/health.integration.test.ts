import { beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import { HealthChecker } from "../../src/core/health.js";
import { NixExecutor } from "../../src/core/nix-executor.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;
const okCheck = async () => ({ status: "ok" as const, latencyMs: 1, lastCheck: new Date().toISOString(), details: "" });
const allOkChecks = { vectorDb: okCheck, graphDb: okCheck, indexer: okCheck, embeddings: okCheck };

describe("HealthChecker Integration", () => {
  let executor: NixExecutor;

  beforeEach(() => {
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 30000,
    });
  });

  it("reports healthy only when required checks pass", async () => {
    const health = await new HealthChecker(executor, allOkChecks).check();
    expect(health.status).toBe(nixAvailable ? "healthy" : "unhealthy");
    expect(health.checks.nix.status).toBe(nixAvailable ? "ok" : "error");
    expect(health.checks.git.status).toBe("ok");
  });

  it("includes all component checks", async () => {
    const health = await new HealthChecker(executor, allOkChecks).check();
    expect(Object.keys(health.checks)).toEqual(expect.arrayContaining([
      "nix", "git", "vectorDb", "graphDb", "indexer", "embeddings",
    ]));
  });

  it("isolates a rejected component check and marks it unhealthy", async () => {
    const health = await new HealthChecker(executor, {
      ...allOkChecks,
      vectorDb: async () => { throw new Error("vector unavailable"); },
    }).check();
    expect(health.status).toBe("unhealthy");
    expect(health.checks.vectorDb).toMatchObject({ status: "error", details: "vector unavailable" });
    expect(health.checks.git.status).toBe("ok");
  });

  it("marks a missing Nix executable as an error", async () => {
    const missingExecutor = new NixExecutor({
      nixBinary: "nix-not-installed",
      experimentalFeatures: [],
      sandbox: false,
      maxBuildTime: 1000,
    });
    const health = await new HealthChecker(missingExecutor, allOkChecks).check();
    expect(health.status).toBe("unhealthy");
    expect(health.checks.nix.status).toBe("error");
  });
});
