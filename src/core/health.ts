// Health check endpoint

import { NixExecutor } from "./nix-executor.js";
import { NixIndexer } from "./nix-indexer.js";
import { VectorStore } from "./vector-store.js";
import { GraphDB } from "./graph-db.js";
import { isEmbedderLoaded } from "./embedding-pipeline.js";
import { HealthCheck, ComponentHealth } from "./types.js";
import { withSpan } from "./tracing.js";
import { packageVersion } from "./version.js";

export interface ComponentHealthChecks {
  vectorDb: () => Promise<ComponentHealth>;
  graphDb: () => Promise<ComponentHealth>;
  indexer: () => Promise<ComponentHealth>;
  embeddings: () => Promise<ComponentHealth>;
}

function component(status: ComponentHealth["status"], details: string): ComponentHealth {
  return { status, latencyMs: 0, lastCheck: new Date().toISOString(), details };
}

export function createCoreHealthChecks(components: {
  vectorStore: VectorStore;
  graphDb: GraphDB;
  indexer: NixIndexer;
}): ComponentHealthChecks {
  return {
    vectorDb: async () => {
      await components.vectorStore.count();
      const persistent = components.vectorStore.isPersistent();
      return component(
        persistent ? "ok" : "warning",
        persistent ? "Atomic JSON vector persistence" : "In-memory vector store; data is not persistent"
      );
    },
    graphDb: async () => component(
      components.graphDb.isAvailable() ? "ok" : "warning",
      components.graphDb.isAvailable() ? "" : "Graph backend is not initialized"
    ),
    indexer: async () => {
      if (!components.indexer.isIndexed()) {
        return component("warning", "Nixpkgs index has not been built");
      }
      const modules = components.indexer.getModuleIndexStatus();
      if (modules.state === "indexed") {
        return component(
          "ok",
          modules.truncated
            ? `NixOS modules indexed from ${modules.path} (truncated at the configured file limit)`
            : `NixOS modules indexed from ${modules.path}`
        );
      }
      return component("warning", modules.reason ?? `NixOS module index is ${modules.state}`);
    },
    embeddings: async () => component(
      isEmbedderLoaded() ? "ok" : "warning",
      isEmbedderLoaded() ? "" : "Embedding model is loaded on demand"
    ),
  };
}

export class HealthChecker {
  private executor: NixExecutor;
  private startTime: number;
  private vectorDbCheck: () => Promise<ComponentHealth>;
  private graphDbCheck: () => Promise<ComponentHealth>;
  private indexerCheck: () => Promise<ComponentHealth>;
  private embeddingsCheck: () => Promise<ComponentHealth>;

  constructor(
    executor: NixExecutor,
    checks: ComponentHealthChecks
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
        this.runComponentCheck(this.vectorDbCheck),
        this.runComponentCheck(this.graphDbCheck),
        this.runComponentCheck(this.indexerCheck),
        this.runComponentCheck(this.embeddingsCheck),
      ]);

      const checks = { nix, git, vectorDb, graphDb, indexer, embeddings };
      const statuses = Object.values(checks).map((c) => c.status);
      let overall: HealthCheck["status"] = "healthy";

      if (statuses.includes("error")) overall = "unhealthy";
      else if (statuses.includes("warning")) overall = "degraded";

      const health: HealthCheck = {
        status: overall,
        checks,
        version: packageVersion(),
        uptime: Date.now() - this.startTime,
      };

      span.setAttribute("health.status", overall);
      return health;
    });
  }

  private async runComponentCheck(check: () => Promise<ComponentHealth>): Promise<ComponentHealth> {
    try {
      return await check();
    } catch (error) {
      return {
        status: "error",
        lastCheck: new Date().toISOString(),
        details: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async checkNix(): Promise<ComponentHealth> {
    const start = Date.now();
    try {
      const result = await this.executor.doctor();
      const latency = Date.now() - start;

      if (result.success) {
        return { status: "ok", latencyMs: latency, lastCheck: new Date().toISOString(), details: "" };
      }
      return { status: "error", latencyMs: latency, lastCheck: new Date().toISOString(), details: result.error ?? "Unknown error" };
    } catch (error) {
      return { status: "error", latencyMs: Date.now() - start, lastCheck: new Date().toISOString(), details: String(error) };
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