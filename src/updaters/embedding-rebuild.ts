// Embedding Rebuild - Incremental embedding updates for knowledge graph

import { readFile, readdir } from "fs/promises";
import { join } from "path";
import { getLogger } from "../core/logger.js";
import { KnowledgeGraph } from "../core/knowledge-graph.js";
import { KnowledgeItem } from "../core/types.js";
import { updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";

const logger = getLogger();

export interface EmbeddingRebuildConfig {
  knowledgeGraph: KnowledgeGraph;
  cacheDir: string;
  batchSize: number;
}

export class EmbeddingRebuild {
  private config: EmbeddingRebuildConfig;

  constructor(config: EmbeddingRebuildConfig) {
    this.config = config;
  }

  async rebuildAll(): Promise<void> {
    return withSpan("updater.embedding-rebuild", async (_span) => {
      const startTime = Date.now();

      try {
        logger.info("Starting embedding rebuild");

        const sources = [
          join(this.config.cacheDir, "docs"),
          join(this.config.cacheDir, "wiki"),
        ];

        let itemsIndexed = 0;

        for (const sourceDir of sources) {
          try {
            const items = await this.loadItemsFromDir(sourceDir);
            if (items.length > 0) {
              await this.config.knowledgeGraph.indexItems(items);
              itemsIndexed += items.length;
              logger.info({
                source: sourceDir,
                items: items.length,
              }, "Items indexed");
            }
          } catch (error) {
            logger.warn({ source: sourceDir, error }, "Failed to load items from directory");
          }
        }

        updaterRunsTotal.labels({ updater: "embedding-rebuild", status: "success" }).inc();

        logger.info({
          itemsIndexed,
          tookMs: Date.now() - startTime,
        }, "Embedding rebuild completed");
      } catch (error) {
        updaterRunsTotal.labels({ updater: "embedding-rebuild", status: "failure" }).inc();
        logger.error({ error }, "Embedding rebuild failed");
        throw error;
      }
    });
  }

  private async loadItemsFromDir(dir: string): Promise<KnowledgeItem[]> {
    try {
      const files = await readdir(dir);
      const items: KnowledgeItem[] = [];

      for (const file of files) {
        if (!file.endsWith(".json")) continue;

        try {
          const content = await readFile(join(dir, file), "utf-8");
          const data = JSON.parse(content);

          if (data.content && data.source) {
            items.push({
              id: data.id ?? file.replace(".json", ""),
              type: data.type ?? "pattern",
              title: data.title ?? data.source,
              content: data.content,
              source: data.source,
              score: 0,
              metadata: data.metadata ?? {},
            });
          }
        } catch (error) {
          logger.warn({ file, error }, "Failed to parse knowledge item");
        }
      }

      return items;
    } catch {
      return [];
    }
  }
}