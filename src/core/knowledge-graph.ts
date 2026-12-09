// Hybrid RAG: Vector search + Graph expansion + Ranking

import { VectorStore } from "./vector-store.js";
import { GraphDB, GraphNode, MAX_GRAPH_DEPTH } from "./graph-db.js";
import { reciprocalRankFusion } from "./hybrid-ranking.js";
import { getEmbedder, embedKnowledgeItems, EmbeddingConfig } from "./embedding-pipeline.js";
import { KnowledgeItem, KnowledgeResult, KnowledgeQueryOptions, KnowledgeGraphOptions, ToolResult, successResult, errorResult } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";
import { knowledgeQueryDuration } from "./metrics.js";

const logger = getLogger();

const DEFAULT_TOP_K = 10;
const DEFAULT_GRAPH_DEPTH = 2;

export interface KnowledgeGraphQueryDefaults {
  topK?: number;
  graphDepth?: number;
}

export class KnowledgeGraph {
  private vectorStore: VectorStore;
  private graphDb: GraphDB;
  private embeddingConfig: EmbeddingConfig;
  private topK: number;
  private graphDepth: number;

  constructor(
    vectorStore: VectorStore,
    graphDb: GraphDB,
    embeddingConfig: EmbeddingConfig,
    queryDefaults: KnowledgeGraphQueryDefaults = {}
  ) {
    this.vectorStore = vectorStore;
    this.graphDb = graphDb;
    this.embeddingConfig = embeddingConfig;
    this.topK = queryDefaults.topK ?? DEFAULT_TOP_K;
    this.graphDepth = Math.max(1, Math.min(queryDefaults.graphDepth ?? DEFAULT_GRAPH_DEPTH, MAX_GRAPH_DEPTH));
  }

  async query(options: KnowledgeQueryOptions): Promise<ToolResult<KnowledgeResult>> {
    return withSpan("knowledge.query", async (_span) => {
      const startTime = Date.now();

      try {
        // 1. Generate query embedding
        const embedder = await getEmbedder(this.embeddingConfig.model);
        const output = await embedder(options.question, { pooling: "mean", normalize: true });
        const queryEmbedding = Array.from(output.data) as number[];

        // 2. Vector search
        const limit = options.limit ?? this.topK;
        const vectorResults = await this.vectorStore.search(queryEmbedding, {
          k: limit,
          filter: { type: options.type },
        });

        // 3. Graph expansion (get related nodes)
        const nodeIds = vectorResults.map((r) => r.id);
        let graphContext: GraphNode[] = [];

        if (nodeIds.length > 0) {
          graphContext = await this.graphDb.expand(nodeIds, {
            depth: this.graphDepth,
            relations: ["CONFIGURES", "DEPENDS_ON", "EXAMPLE_OF", "OVERRIDES"],
          });
        }

        // 4. Fuse vector and graph candidates with reciprocal rank fusion.
        const ranked = reciprocalRankFusion(vectorResults, graphContext, { limit });
        const degradedReason = !this.graphDb.isAvailable()
          ? "graph_unavailable"
          : graphContext.length === 0 ? "no_graph_matches" : undefined;

        const tookMs = Date.now() - startTime;
        knowledgeQueryDuration.observe({ type: options.type ?? "all" }, tookMs / 1000);

        return successResult({
          results: ranked.results,
          query: options.question,
          tookMs,
          mode: ranked.graphContributed ? "hybrid" : "vector",
          ...(degradedReason ? { degradedReason } : {}),
        });
      } catch (error) {
        logger.error({ error, question: options.question }, "Knowledge query failed");
        return errorResult(String(error));
      }
    });
  }

  async graph(options: KnowledgeGraphOptions): Promise<ToolResult<unknown[]>> {
    return withSpan("knowledge.graph", async (_span) => {
      try {
        const context = await this.graphDb.expand([options.nodeId], {
          depth: options.depth ?? 2,
          relations: options.relations,
        });
        return successResult(context);
      } catch (error) {
        logger.error({ error, nodeId: options.nodeId }, "Graph expansion failed");
        return errorResult(String(error));
      }
    });
  }

  async findExamples(spec: { package: string; language?: string; framework?: string; limit?: number }): Promise<ToolResult<KnowledgeItem[]>> {
    return withSpan("knowledge.examples", async (_span) => {
      try {
        const results = await this.graphDb.findExamples(spec.package, {
          language: spec.language,
          framework: spec.framework,
          limit: spec.limit,
        });

        const examples = results.map((example) => ({
          id: example.id,
          type: "example" as const,
          title: `Example: ${example.description}`,
          content: example.code,
          source: example.repo_url,
          score: 1.0,
          metadata: { stars: example.stars, language: example.language, framework: example.framework },
        }));

        return successResult(examples);
      } catch (error) {
        logger.error({ error, spec }, "Find examples failed");
        return errorResult(String(error));
      }
    });
  }

  async traceOption(option: string): Promise<ToolResult<unknown[]>> {
    return withSpan("knowledge.trace_option", async (_span) => {
      try {
        const results = await this.graphDb.traceOption(option);
        return successResult(results);
      } catch (error) {
        logger.error({ error, option }, "Trace option failed");
        return errorResult(String(error));
      }
    });
  }

  async indexItems(items: KnowledgeItem[]): Promise<void> {
    return withSpan("knowledge.index", async (_span) => {
      // 1. Generate embeddings
      const itemsWithEmbeddings = await embedKnowledgeItems(items, this.embeddingConfig);

      // 2. Store in vector DB
      await this.vectorStore.upsert(itemsWithEmbeddings);

      // 3. Store in graph DB: all nodes first, then relationships, so an edge
      // never points to a node that appears later in the same batch.
      for (const item of itemsWithEmbeddings) {
        await this.indexNodesToGraph(item);
      }
      for (const item of itemsWithEmbeddings) {
        await this.indexRelationshipsToGraph(item);
      }
    });
  }

  private async indexNodesToGraph(item: KnowledgeItem): Promise<void> {
    switch (item.type) {
      case "option":
        await this.graphDb.upsertNode("Option", {
          itemId: item.id,
          name: item.metadata["optionName"] as string,
          type: item.metadata["optionType"] as string,
          description: item.content,
          default: item.metadata["default"] as string,
          example: item.metadata["example"] as string,
          module: item.metadata["module"] as string,
          file: item.metadata["file"] as string,
        });
        break;

      case "package":
        await this.graphDb.upsertNode("Package", {
          itemId: item.id,
          name: item.metadata["packageName"] as string,
          version: item.metadata["version"] as string,
          description: item.content,
          homepage: item.metadata["homepage"] as string,
          license: item.metadata["license"] as string,
          platforms: item.metadata["platforms"] as string[],
          maintainers: item.metadata["maintainers"] as string[],
          file: item.metadata["file"] as string,
        });
        break;

      case "module":
        await this.graphDb.upsertNode("Module", {
          itemId: item.id,
          name: item.metadata["moduleName"] as string,
          description: item.content,
          file: item.metadata["file"] as string,
        });
        break;

      case "example":
        await this.graphDb.upsertNode("Example", {
          id: item.id,
          itemId: item.id,
          code: item.content,
          description: item.title,
          repo_url: item.source,
          stars: item.metadata["stars"] as number,
          language: item.metadata["language"] as string,
          framework: item.metadata["framework"] as string,
        });
        break;
    }
  }

  private async indexRelationshipsToGraph(item: KnowledgeItem): Promise<void> {
    switch (item.type) {
      case "option":
        if (item.metadata["module"]) {
          await this.graphDb.upsertRelationship(
            "Module", "name", item.metadata["module"] as string,
            "CONFIGURES",
            "Option", "name", item.metadata["optionName"] as string
          );
        }
        break;

      case "example":
        for (const pkg of (item.metadata["packages"] as string[]) ?? []) {
          await this.graphDb.upsertRelationship(
            "Example", "id", item.id,
            "EXAMPLE_OF",
            "Package", "name", pkg
          );
        }
        break;
    }
  }

}