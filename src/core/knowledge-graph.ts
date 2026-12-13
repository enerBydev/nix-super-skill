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

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];
}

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
        const limit = options.limit ?? this.topK;

        // 1. Generate the query embedding. When the model cannot run (offline
        // without a cached model, missing runtime) the query falls back to
        // keyword search instead of failing, and says so in degradedReason.
        let queryEmbedding: number[] | undefined;
        let embeddingError: string | undefined;
        try {
          const embedder = await getEmbedder(this.embeddingConfig.model);
          const output = await embedder(options.question, { pooling: "mean", normalize: true });
          queryEmbedding = Array.from(output.data) as number[];
        } catch (error) {
          embeddingError = error instanceof Error ? error.message : String(error);
          logger.warn({ error: embeddingError }, "Query embedding unavailable; using lexical search");
        }

        // 2. Vector search, or the explicit lexical fallback.
        let vectorResults: KnowledgeItem[];
        if (queryEmbedding) {
          try {
            vectorResults = await this.vectorStore.search(queryEmbedding, { k: limit, filter: { type: options.type } });
          } catch (error) {
            // A query embedding the store cannot use (for example a model with
            // another dimension) degrades like a missing model instead of failing.
            embeddingError = error instanceof Error ? error.message : String(error);
            vectorResults = await this.vectorStore.searchText(options.question, {
              k: limit,
              filter: { type: options.type },
            });
          }
        } else {
          vectorResults = await this.vectorStore.searchText(options.question, {
            k: limit,
            filter: { type: options.type },
          });
        }

        // 3. Graph expansion (get related nodes)
        const nodeIds = vectorResults.map((r) => r.id);
        let graphContext: GraphNode[] = [];

        if (nodeIds.length > 0) {
          graphContext = await this.graphDb.expand(nodeIds, {
            depth: this.graphDepth,
            relations: ["CONFIGURES", "DEPENDS_ON", "EXAMPLE_OF", "OVERRIDES"],
          });
        }

        // 4. Fuse the candidates with reciprocal rank fusion.
        const ranked = reciprocalRankFusion(vectorResults, graphContext, { limit });
        const results = embeddingError
          // The fusion labels every vector-side candidate "vector"; in the
          // lexical fallback that label would be wrong.
          ? ranked.results.map((item) => {
              const sources = item.metadata["rankSources"];
              return Array.isArray(sources)
                ? { ...item, metadata: { ...item.metadata, rankSources: sources.map((source) => (source === "vector" ? "lexical" : source)) } }
                : item;
            })
          : ranked.results;
        const degradedReason = embeddingError
          ? "embedding_unavailable"
          : !this.graphDb.isAvailable()
            ? "graph_unavailable"
            : graphContext.length === 0 ? "no_graph_matches" : undefined;

        const tookMs = Date.now() - startTime;
        knowledgeQueryDuration.observe({ type: options.type ?? "all" }, tookMs / 1000);

        return successResult({
          results,
          query: options.question,
          tookMs,
          // Never claim hybrid success: without embeddings this is lexical.
          mode: embeddingError ? "lexical" : ranked.graphContributed ? "hybrid" : "vector",
          ...(degradedReason ? { degradedReason } : {}),
          ...(embeddingError ? { degradedDetail: embeddingError } : {}),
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
          source: example.source_url ?? example.repo_url,
          score: 1.0,
          metadata: {
            stars: example.stars,
            language: example.language,
            framework: example.framework,
            ...(example.revision ? { revision: example.revision } : {}),
            ...(example.path ? { path: example.path } : {}),
            ...(example.source_url ? { sourceUrl: example.source_url } : {}),
          },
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

  /**
   * Index items with embeddings. When `deadline` is given, work stops before
   * the next batch once it has passed and the remaining items are returned
   * unindexed, so a caller's time budget is actually enforced instead of only
   * checked before the work starts.
   */
  async indexItems(
    items: KnowledgeItem[],
    options: { deadline?: number } = {}
  ): Promise<{ indexed: number; remaining: KnowledgeItem[] }> {
    return withSpan("knowledge.index", async (_span) => {
      // Process in batches so the deadline can stop the work between them.
      const batchSize = this.embeddingConfig.batchSize;
      let indexed = 0;
      for (let start = 0; start < items.length; start += batchSize) {
        if (start > 0 && options.deadline !== undefined && Date.now() > options.deadline) {
          return { indexed, remaining: items.slice(start) };
        }
        const batch = items.slice(start, start + batchSize);
        const itemsWithEmbeddings = await embedKnowledgeItems(batch, this.embeddingConfig);
        await this.storeItems(itemsWithEmbeddings);
        indexed += batch.length;
      }
      return { indexed, remaining: [] };
    });
  }

  /**
   * Index items without embeddings, for the documented fallback when the
   * embedding model cannot run. The vector store keeps them (they score 0 in
   * vector search) and lexical search plus graph traversal stay usable.
   */
  async indexItemsWithoutEmbeddings(items: KnowledgeItem[]): Promise<void> {
    return withSpan("knowledge.index_lexical", async (_span) => {
      await this.storeItems(items);
    });
  }

  /** Current persisted index size, without loading any model. */
  async indexStats(): Promise<{ vectorItems: number; graph: { nodes: number; edges: number } }> {
    return { vectorItems: await this.vectorStore.count(), graph: this.graphDb.getStats() };
  }

  /** Stored items among `ids`, for idempotent bootstrap decisions. */
  async storedItems(ids: string[]): Promise<KnowledgeItem[]> {
    return this.vectorStore.stored(ids);
  }

  private async storeItems(items: KnowledgeItem[]): Promise<void> {
    // 1. Store in vector DB
    await this.vectorStore.upsert(items);

    // 2. Store in graph DB: all nodes first, then relationships, so an edge
    // never points to a node that appears later in the same batch.
    for (const item of items) {
      await this.indexNodesToGraph(item);
    }
    for (const item of items) {
      await this.indexRelationshipsToGraph(item);
    }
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

      case "pattern":
        await this.graphDb.upsertNode("Pattern", {
          id: item.id,
          itemId: item.id,
          name: item.title,
          description: item.content,
          source: item.source,
          ...(typeof item.metadata["path"] === "string" ? { file: item.metadata["path"] } : {}),
        });
        break;

      case "example":
        await this.graphDb.upsertNode("Example", {
          id: item.id,
          itemId: item.id,
          code: item.content,
          description: item.title,
          repo_url: stringValue(item.metadata["repoUrl"]) ?? item.source,
          source_url: stringValue(item.metadata["sourceUrl"]) ?? item.source,
          revision: stringValue(item.metadata["revision"]),
          path: stringValue(item.metadata["path"]),
          stars: typeof item.metadata["stars"] === "number" ? item.metadata["stars"] : 0,
          language: stringValue(item.metadata["language"]),
          framework: stringValue(item.metadata["framework"]),
          packages: stringArray(item.metadata["packages"]),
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
        for (const pkg of stringArray(item.metadata["packages"])) {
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