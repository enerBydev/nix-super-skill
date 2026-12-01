// Hybrid RAG: Vector search + Graph expansion + Ranking

import { VectorStore } from "./vector-store.js";
import { GraphDB } from "./graph-db.js";
import { getEmbedder, embedKnowledgeItems, EmbeddingConfig } from "./embedding-pipeline.js";
import { KnowledgeItem, KnowledgeResult, KnowledgeQueryOptions, KnowledgeGraphOptions, ToolResult, successResult, errorResult } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";
import { knowledgeQueryDuration } from "./metrics.js";

const logger = getLogger();

export class KnowledgeGraph {
  private vectorStore: VectorStore;
  private graphDb: GraphDB;
  private embeddingConfig: EmbeddingConfig;

  constructor(vectorStore: VectorStore, graphDb: GraphDB, embeddingConfig: EmbeddingConfig) {
    this.vectorStore = vectorStore;
    this.graphDb = graphDb;
    this.embeddingConfig = embeddingConfig;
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
        const vectorResults = await this.vectorStore.search(queryEmbedding, {
          k: options.limit ?? 10,
          filter: { type: options.type },
        });

        // 3. Graph expansion (get related nodes)
        const nodeIds = vectorResults.map((r) => r.id);
        let graphContext: unknown[] = [];

        if (nodeIds.length > 0) {
          graphContext = await this.graphDb.expand(nodeIds, {
            depth: 2,
            relations: ["CONFIGURES", "DEPENDS_ON", "EXAMPLE_OF", "OVERRIDES"],
          });
        }

        // 4. Merge and rank
        const merged = this.mergeAndRank(vectorResults, graphContext, options);

        const tookMs = Date.now() - startTime;
        knowledgeQueryDuration.observe({ type: options.type ?? "all" }, tookMs / 1000);

        return successResult({
          results: merged.results.slice(0, options.limit ?? 10),
          query: options.question,
          tookMs,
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
        // Query graph for examples using the package
        const cypher = `
          MATCH (e:Example)-[:EXAMPLE_OF]->(p:Package {name: $pkg})
          ${spec.language ? "WHERE e.language = $lang" : ""}
          ${spec.framework ? "AND e.framework = $fw" : ""}
          RETURN e ORDER BY e.stars DESC LIMIT $limit
        `;
        const results = await this.graphDb.query(cypher, {
          pkg: spec.package,
          lang: spec.language,
          fw: spec.framework,
          limit: spec.limit ?? 5,
        });

        const examples = results.map((r: any) => ({
          id: r.e.id,
          type: "example" as const,
          title: `Example: ${r.e.description}`,
          content: r.e.code,
          source: r.e.repo_url,
          score: 1.0,
          metadata: { stars: r.e.stars, language: r.e.language, framework: r.e.framework },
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
        const cypher = `
          MATCH path = (o:Option {name: $opt})<-[:CONFIGURES*]-(m:Module)
          RETURN path, m.file, m.type
        `;
        const results = await this.graphDb.query(cypher, { opt: option });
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

      // 3. Store in graph DB
      for (const item of itemsWithEmbeddings) {
        await this.indexToGraph(item);
      }
    });
  }

  private async indexToGraph(item: KnowledgeItem): Promise<void> {
    // Map knowledge item types to graph nodes
    switch (item.type) {
      case "option":
        await this.graphDb.upsertNode("Option", {
          name: item.metadata["optionName"] as string,
          type: item.metadata["optionType"] as string,
          description: item.content,
          default: item.metadata["default"] as string,
          example: item.metadata["example"] as string,
          module: item.metadata["module"] as string,
          file: item.metadata["file"] as string,
        });
        // Link to module
        if (item.metadata["module"]) {
          await this.graphDb.upsertRelationship(
            "Module", "name", item.metadata["module"] as string,
            "CONFIGURES",
            "Option", "name", item.metadata["optionName"] as string
          );
        }
        break;

      case "package":
        await this.graphDb.upsertNode("Package", {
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
          name: item.metadata["moduleName"] as string,
          description: item.content,
          file: item.metadata["file"] as string,
        });
        break;

      case "example":
        await this.graphDb.upsertNode("Example", {
          id: item.id,
          code: item.content,
          description: item.title,
          repo_url: item.source,
          stars: item.metadata["stars"] as number,
          language: item.metadata["language"] as string,
          framework: item.metadata["framework"] as string,
        });
        // Link to packages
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

  private mergeAndRank(
    vectorResults: KnowledgeItem[],
    _graphContext: unknown[],
    _options: KnowledgeQueryOptions
  ): { results: KnowledgeItem[] } {
    // Simple merge: vector results first, then graph context
    // In production: use reciprocal rank fusion, cross-encoder reranking
    const seen = new Set<string>();
    const results: KnowledgeItem[] = [];

    // Add vector results
    for (const item of vectorResults) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        results.push(item);
      }
    }

    // Add graph context items (would need to convert to KnowledgeItem)
    // For now, just return vector results
    return { results };
  }
}