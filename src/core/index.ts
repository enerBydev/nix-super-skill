// Core Engine Index - Main entry point for Nix Super Skill

import { NixExecutor } from "./nix-executor.js";
import { NixIndexer } from "./nix-indexer.js";
import { VectorStore } from "./vector-store.js";
import { GraphDB } from "./graph-db.js";
import { KnowledgeGraph } from "./knowledge-graph.js";
import { PipelineEngine } from "./pipeline-engine.js";
import { HealthChecker } from "./health.js";
import { initLogger } from "./logger.js";
import { initTracing } from "./tracing.js";
import type { NixConfig } from "./types.js";

export interface NixSuperSkillConfig {
  nix: NixConfig;
  knowledgeGraph: {
    embeddingsModel: string;
    vectorDb: "sqlite-vec" | "chroma" | "qdrant";
    graphDb: "kuzu" | "sqlite";
    dataDir: string;
  };
  logging: {
    level: "trace" | "debug" | "info" | "warn" | "error";
    prettyPrint: boolean;
  };
  updater: {
    autoUpdate: boolean;
    updateInterval: string;
    nixpkgsChannels: string[];
  };
}

export interface NixSuperSkillContext {
  executor: NixExecutor;
  indexer: NixIndexer;
  vectorStore: VectorStore;
  graphDb: GraphDB;
  knowledgeGraph: KnowledgeGraph;
  pipelineEngine: PipelineEngine;
  healthChecker: HealthChecker;
  config: NixSuperSkillConfig;
}

export async function createNixSuperSkill(config: NixSuperSkillConfig): Promise<NixSuperSkillContext> {
  // Initialize observability
  initLogger(config.logging);
  initTracing();

  // Initialize core components
  const executor = new NixExecutor(config.nix);
  const indexer = new NixIndexer(config.nix);
  const vectorStore = new VectorStore({
    dataDir: config.knowledgeGraph.dataDir,
    dimension: 768,
  });
  const graphDb = new GraphDB({ dataDir: config.knowledgeGraph.dataDir });
  const knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: 512,
    chunkOverlap: 50,
    batchSize: 32,
  });
  const pipelineEngine = new PipelineEngine("", []);
  await pipelineEngine.loadPipelines("");
  const healthChecker = new HealthChecker(executor, {
    vectorDb: async () => ({ status: "ok", latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
    graphDb: async () => ({ status: "ok", latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
    indexer: async () => ({ status: "ok", latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
    embeddings: async () => ({ status: "ok", latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
  });

  return {
    executor,
    indexer,
    vectorStore,
    graphDb,
    knowledgeGraph,
    pipelineEngine,
    healthChecker,
    config,
  };
}

// Re-export core types and utilities
export * from "./types.js";
export * from "./errors.js";
export * from "./config.js";
export * from "./logger.js";
export * from "./tracing.js";
export * from "./metrics.js";
export * from "./nix-executor.js";
export * from "./nix-indexer.js";
export * from "./health.js";
export * from "./cache.js";
export * from "./vector-store.js";
export * from "./graph-db.js";
export * from "./embedding-pipeline.js";
export * from "./knowledge-graph.js";
export * from "./pipeline-engine.js";
export * from "./agent-protocol.js";