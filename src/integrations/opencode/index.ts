// OpenCode plugin entry point

import { Tool } from "../../core/types.js";
import { NixExecutor } from "../../core/nix-executor.js";
import { NixIndexer } from "../../core/nix-indexer.js";
import { KnowledgeGraph } from "../../core/knowledge-graph.js";
import { KnowledgeBootstrap } from "../../core/knowledge-bootstrap.js";
import { PipelineEngine } from "../../core/pipeline-engine.js";
import { VectorStore } from "../../core/vector-store.js";
import { GraphDB } from "../../core/graph-db.js";
import { loadConfig } from "../../core/config.js";
import { initLogger } from "../../core/logger.js";
import { initTracing } from "../../core/tracing.js";
import { HealthChecker, createCoreHealthChecks } from "../../core/health.js";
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
  const indexer = new NixIndexer({
    ...config.nix,
    nixpkgsPath: config.nix.nixpkgsPath ?? "",
  });
  const vectorStore = new VectorStore({
    dataDir: config.knowledgeGraph.dataDir,
    dimension: 768,
    minScore: config.knowledgeGraph.minScore,
    backend: config.knowledgeGraph.vectorBackend,
  });
  const graphDb = new GraphDB({ dataDir: config.knowledgeGraph.dataDir });
  const knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: config.knowledgeGraph.chunkSize,
    chunkOverlap: config.knowledgeGraph.chunkOverlap,
    batchSize: 32,
  }, {
    topK: config.knowledgeGraph.topK,
    graphDepth: config.knowledgeGraph.graphDepth,
  });
  const pipelineEngine = new PipelineEngine(undefined, []);
  await pipelineEngine.loadPipelines();

  // Health checker
  const healthChecker = new HealthChecker(
    executor,
    createCoreHealthChecks({ vectorStore, graphDb, indexer })
  );

  // Bootstrap the packaged knowledge index on first knowledge use, so a fresh
  // install returns real results without knowing about updaters. The work is
  // bounded and happens inside the first knowledge tool call, never at startup.
  const bootstrap = new KnowledgeBootstrap(knowledgeGraph, {
    dataDir: config.knowledgeGraph.dataDir,
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: config.knowledgeGraph.chunkSize,
    chunkOverlap: config.knowledgeGraph.chunkOverlap,
  });

  // Create tools and make them available to pipeline steps.
  const tools = createOpenCodeTools(executor, knowledgeGraph, pipelineEngine, { bootstrap });
  for (const tool of tools) pipelineEngine.registerTool(tool);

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