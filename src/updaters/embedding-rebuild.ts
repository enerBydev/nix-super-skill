// Embedding Rebuild - Chunk and persist fetched knowledge documents

import { readFile, readdir } from "fs/promises";
import { join } from "path";
import { createHash } from "node:crypto";
import { getLogger } from "../core/logger.js";
import { KnowledgeGraph } from "../core/knowledge-graph.js";
import { chunkText } from "../core/embedding-pipeline.js";
import { KnowledgeItem } from "../core/types.js";
import { updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";

const logger = getLogger();

export interface EmbeddingRebuildConfig {
  knowledgeGraph: KnowledgeGraph;
  cacheDir: string;
  batchSize: number;
  chunkSize?: number;
  chunkOverlap?: number;
}

export interface EmbeddingRebuildResult {
  documentsIndexed: number;
  chunksIndexed: number;
}

export class EmbeddingRebuild {
  private config: EmbeddingRebuildConfig;

  constructor(config: EmbeddingRebuildConfig) {
    this.config = config;
  }

  async rebuildAll(): Promise<EmbeddingRebuildResult> {
    return withSpan("updater.embedding-rebuild", async (_span) => {
      const startTime = Date.now();
      try {
        logger.info("Starting embedding rebuild");
        const sources = [join(this.config.cacheDir, "docs"), join(this.config.cacheDir, "wiki")];
        const seenChunkHashes = new Set<string>();
        let documentsIndexed = 0;
        let chunksIndexed = 0;

        for (const sourceDir of sources) {
          const items = await this.loadItemsFromDir(sourceDir, seenChunkHashes);
          if (items.length === 0) continue;
          await this.config.knowledgeGraph.indexItems(items);
          documentsIndexed += new Set(items.map((item) => item.metadata["sourceId"])).size;
          chunksIndexed += items.length;
          logger.info({ source: sourceDir, chunks: items.length }, "Items indexed");
        }

        if (chunksIndexed === 0) {
          throw new Error(`No knowledge documents found in ${sources.join(" or ")}`);
        }

        updaterRunsTotal.labels({ updater: "embedding-rebuild", status: "success" }).inc();
        const result = { documentsIndexed, chunksIndexed };
        logger.info({ ...result, tookMs: Date.now() - startTime }, "Embedding rebuild completed");
        return result;
      } catch (error) {
        updaterRunsTotal.labels({ updater: "embedding-rebuild", status: "failure" }).inc();
        logger.error({ error }, "Embedding rebuild failed");
        throw error;
      }
    });
  }

  private async loadItemsFromDir(dir: string, seenChunkHashes: Set<string>): Promise<KnowledgeItem[]> {
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      return [];
    }

    const items: KnowledgeItem[] = [];
    for (const file of files.sort()) {
      if (!file.endsWith(".json")) continue;
      try {
        const data = JSON.parse(await readFile(join(dir, file), "utf8")) as Record<string, unknown>;
        if (typeof data["content"] !== "string" || data["content"].length === 0) continue;

        const sourceId = typeof data["id"] === "string" ? data["id"] : file.replace(/\.json$/, "");
        const source = typeof data["source"] === "string"
          ? data["source"]
          : typeof data["url"] === "string" ? data["url"] : file;
        const title = typeof data["title"] === "string" ? data["title"] : source;
        const requestedType = data["type"];
        const type = ["option", "package", "module", "example", "pattern"].includes(String(requestedType))
          ? requestedType as KnowledgeItem["type"]
          : "pattern";
        const chunks = chunkText(
          data["content"],
          this.config.chunkSize ?? 512,
          this.config.chunkOverlap ?? 50
        );
        const metadata = typeof data["metadata"] === "object" && data["metadata"] !== null
          ? data["metadata"] as Record<string, unknown>
          : {};

        chunks.forEach((content, index) => {
          const hash = createHash("sha256").update(content).digest("hex");
          if (seenChunkHashes.has(hash)) return;
          seenChunkHashes.add(hash);
          items.push({
            id: `${sourceId}#chunk-${index}`,
            type,
            title: chunks.length > 1 ? `${title} (part ${index + 1}/${chunks.length})` : title,
            content,
            source,
            score: 0,
            metadata: {
              ...metadata,
              sourceId,
              chunkIndex: index,
              fetchedAt: data["fetchedAt"] ?? data["lastModified"],
              url: data["url"],
            },
          });
        });
      } catch (error) {
        logger.warn({ file, error }, "Failed to parse knowledge item");
      }
    }
    return items;
  }
}
