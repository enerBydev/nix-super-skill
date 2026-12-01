import { describe, it, expect, beforeEach, beforeAll } from "vitest";
import { HealthChecker } from "../../src/core/health.js";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

let nixAvailable = false;

describe("HealthChecker Integration", () => {
  let executor: NixExecutor;
  let healthChecker: HealthChecker;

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
      maxBuildTime: 30000,
    });

    healthChecker = new HealthChecker(executor, {
      vectorDb: async () => ({ status: "ok", latencyMs: 1, lastCheck: new Date().toISOString(), details: "" }),
      graphDb: async () => ({ status: "ok", latencyMs: 1, lastCheck: new Date().toISOString(), details: "" }),
      indexer: async () => ({ status: "ok", latencyMs: 1, lastCheck: new Date().toISOString(), details: "" }),
      embeddings: async () => ({ status: "ok", latencyMs: 1, lastCheck: new Date().toISOString(), details: "" }),
    });
  });

  it("should return valid health status", async () => {
    const health = await healthChecker.check();
    expect(["healthy", "degraded", "unhealthy"]).toContain(health.status);
    expect(health.checks.nix).toBeDefined();
    expect(health.checks.git).toBeDefined();
  });

  it("should include all component checks", async () => {
    const health = await healthChecker.check();
    expect(Object.keys(health.checks)).toContain("nix");
    expect(Object.keys(health.checks)).toContain("git");
    expect(Object.keys(health.checks)).toContain("vectorDb");
    expect(Object.keys(health.checks)).toContain("graphDb");
    expect(Object.keys(health.checks)).toContain("indexer");
    expect(Object.keys(health.checks)).toContain("embeddings");
  });
});