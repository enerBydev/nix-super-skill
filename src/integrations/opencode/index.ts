// OpenCode plugin entry point

import { Tool } from "../../core/types.js";
import { NixExecutor } from "../../core/nix-executor.js";
import { KnowledgeGraph } from "../../core/knowledge-graph.js";
import { PipelineEngine } from "../../core/pipeline-engine.js";
import { VectorStore } from "../../core/vector-store.js";
import { GraphDB } from "../../core/graph-db.js";
import { loadConfig } from "../../core/config.js";
import { initLogger } from "../../core/logger.js";
import { initTracing } from "../../core/tracing.js";
import { HealthChecker } from "../../core/health.js";
import { createOpenCodeTools, preToolHook, postToolHook } from "./opencode-tools.js";

export interface OpenCodeSkillContext {
  tools: Tool[];
  healthCheck: () => Promise<any>;
  shutdown: () => Promise<void>;
  preTool: (toolName: string, args: Record<string, unknown>) => Promise<void>;
  postTool: (toolName: string, args: Record<string, unknown>, result: any) => Promise<void>;
}

let activeSkill: OpenCodeSkillContext | null = null;

export async function createOpenCodeSkill(): Promise<OpenCodeSkillContext> {
  // Initialize observability
  const config = loadConfig();
  initLogger(config.logging);
  initTracing();

  // Initialize core components
  const executor = new NixExecutor({
    ...config.nix,
    nixpkgsPath: config.nix.nixpkgsPath ?? "",
  });
  const vectorStore = new VectorStore({
    dataDir: config.knowledgeGraph.dataDir,
    dimension: 768,
  });
  const graphDb = new GraphDB({ dataDir: config.knowledgeGraph.dataDir });
  const knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: config.knowledgeGraph.chunkSize,
    chunkOverlap: config.knowledgeGraph.chunkOverlap,
    batchSize: 32,
  });
  const pipelineEngine = new PipelineEngine("", []);
  await pipelineEngine.loadPipelines("");

  // Health checker
  const healthChecker = new HealthChecker(executor, {
    vectorDb: () => vectorStore.count().then(() => ({ status: "ok" as const, latencyMs: 0, lastCheck: new Date().toISOString(), details: "" })),
    graphDb: () => Promise.resolve({ status: "ok" as const, latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
    indexer: () => Promise.resolve({ status: "ok" as const, latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
    embeddings: () => Promise.resolve({ status: "ok" as const, latencyMs: 0, lastCheck: new Date().toISOString(), details: "" }),
  });

  // Create tools
  const tools = createOpenCodeTools(executor, knowledgeGraph, pipelineEngine);

  activeSkill = {
    tools,
    healthCheck: () => healthChecker.check(),
    shutdown: async () => {
      vectorStore.close();
      graphDb.close();
      activeSkill = null;
    },
    preTool: preToolHook,
    postTool: postToolHook,
  };
  return activeSkill;
}

export async function shutdown(): Promise<void> {
  await activeSkill?.shutdown();
}