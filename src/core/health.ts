// Health check endpoint

import { NixExecutor } from "./nix-executor.js";
import { HealthCheck, ComponentHealth } from "./types.js";
import { withSpan } from "./tracing.js";

export class HealthChecker {
  private executor: NixExecutor;
  private startTime: number;
  private vectorDbCheck: () => Promise<ComponentHealth>;
  private graphDbCheck: () => Promise<ComponentHealth>;
  private indexerCheck: () => Promise<ComponentHealth>;
  private embeddingsCheck: () => Promise<ComponentHealth>;

  constructor(
    executor: NixExecutor,
    checks: {
      vectorDb: () => Promise<ComponentHealth>;
      graphDb: () => Promise<ComponentHealth>;
      indexer: () => Promise<ComponentHealth>;
      embeddings: () => Promise<ComponentHealth>;
    }
  ) {
    this.executor = executor;
    this.startTime = Date.now();
    this.vectorDbCheck = checks.vectorDb;
    this.graphDbCheck = checks.graphDb;
    this.indexerCheck = checks.indexer;
    this.embeddingsCheck = checks.embeddings;
  }

  async check(): Promise<HealthCheck> {
    return withSpan("health.check", async (span) => {
      const [nix, git, vectorDb, graphDb, indexer, embeddings] = await Promise.all([
        this.checkNix(),
        this.checkGit(),
        this.vectorDbCheck(),
        this.graphDbCheck(),
        this.indexerCheck(),
        this.embeddingsCheck(),
      ]);

      const checks = { nix, git, vectorDb, graphDb, indexer, embeddings };
      const statuses = Object.values(checks).map((c) => c.status);
      let overall: HealthCheck["status"] = "healthy";

      if (statuses.includes("error")) overall = "unhealthy";
      else if (statuses.includes("warning")) overall = "degraded";

      const health: HealthCheck = {
        status: overall,
        checks,
        version: "0.1.0",
        uptime: Date.now() - this.startTime,
      };

      span.setAttribute("health.status", overall);
      return health;
    });
  }

  private async checkNix(): Promise<ComponentHealth> {
    const start = Date.now();
    try {
      const result = await this.executor.doctor();
      const latency = Date.now() - start;

      if (result.success) {
        return { status: "ok", latencyMs: latency, lastCheck: new Date().toISOString(), details: "" };
      }
      return { status: "warning", latencyMs: latency, lastCheck: new Date().toISOString(), details: result.error ?? "Unknown error" };
    } catch (error) {
      return { status: "warning", latencyMs: Date.now() - start, lastCheck: new Date().toISOString(), details: String(error) };
    }
  }

  private async checkGit(): Promise<ComponentHealth> {
    const start = Date.now();
    try {
      const { spawn } = await import("child_process");
      await new Promise<void>((resolve, reject) => {
        const child = spawn("git", ["--version"]);
        child.on("exit", (code) => (code === 0 ? resolve() : reject()));
        child.on("error", reject);
      });
      return { status: "ok", latencyMs: Date.now() - start, lastCheck: new Date().toISOString(), details: "" };
    } catch {
      return { status: "error", latencyMs: Date.now() - start, lastCheck: new Date().toISOString(), details: "git not available" };
    }
  }
}