// Embedding Rebuild - Chunk and persist fetched knowledge documents

import { readFile, readdir } from "fs/promises";
import { basename, join } from "path";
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
  maxDocumentFiles?: number;
}

export interface EmbeddingRebuildResult {
  documentsIndexed: number;
  chunksIndexed: number;
}

interface KnowledgeSource {
  dir: string;
  recursive: boolean;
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
        const sources: KnowledgeSource[] = [
          { dir: join(this.config.cacheDir, "docs"), recursive: false },
          { dir: join(this.config.cacheDir, "wiki"), recursive: false },
          { dir: join(this.config.cacheDir, "github"), recursive: true },
          { dir: join(this.config.cacheDir, "nixpkgs"), recursive: true },
        ];
        const seenChunkHashes = new Set<string>();
        let documentsIndexed = 0;
        let chunksIndexed = 0;

        for (const source of sources) {
          const items = await this.loadItemsFromDir(source.dir, seenChunkHashes, source.recursive);
          if (items.length === 0) continue;
          await this.config.knowledgeGraph.indexItems(items);
          documentsIndexed += new Set(items.map((item) => item.metadata["sourceId"])).size;
          chunksIndexed += items.length;
          logger.info({ source: source.dir, chunks: items.length }, "Items indexed");
        }

        if (chunksIndexed === 0) {
          throw new Error(`No knowledge documents found in ${sources.map((source) => source.dir).join(" or ")}`);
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

  private async collectJsonFiles(dir: string, recursive: boolean): Promise<string[]> {
    const limit = this.config.maxDocumentFiles ?? 10_000;
    const files: string[] = [];

    const walk = async (current: string): Promise<void> => {
      if (files.length >= limit) return;
      let entries;
      try {
        entries = await readdir(current, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        if (files.length >= limit) return;
        const path = join(current, entry.name);
        if (entry.isDirectory()) {
          // Only descend into real directories; never follow symlinks.
          if (recursive) await walk(path);
        } else if (entry.isFile() && entry.name.endsWith(".json")) {
          files.push(path);
        }
      }
    };

    await walk(dir);
    return files;
  }

  private async loadItemsFromDir(dir: string, seenChunkHashes: Set<string>, recursive = false): Promise<KnowledgeItem[]> {
    const items: KnowledgeItem[] = [];
    for (const file of await this.collectJsonFiles(dir, recursive)) {
      try {
        const data = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
        items.push(...this.itemsFromDocument(data, file, seenChunkHashes));
      } catch (error) {
        logger.warn({ file, error }, "Failed to parse knowledge item");
      }
    }
    return items;
  }

  private itemsFromDocument(data: Record<string, unknown>, file: string, seenChunkHashes: Set<string>): KnowledgeItem[] {
    const provenance = typeof data["provenance"] === "object" && data["provenance"] !== null
      ? data["provenance"] as Record<string, unknown>
      : {};
    const fileName = basename(file);
    const sourceId = typeof data["id"] === "string" ? data["id"] : fileName.replace(/\.json$/, "");
    const source = typeof provenance["sourceUrl"] === "string"
      ? provenance["sourceUrl"]
      : typeof data["source"] === "string"
        ? data["source"]
        : typeof data["url"] === "string" ? data["url"] : fileName;
    const title = typeof data["title"] === "string" ? data["title"] : source;
    const fetchedAt = provenance["fetchedAt"] ?? data["fetchedAt"] ?? data["lastModified"];
    const sourceType = typeof provenance["sourceType"] === "string" ? provenance["sourceType"] : undefined;
    const revision = typeof provenance["revision"] === "string" ? provenance["revision"] : undefined;

    const rawChunks = data["chunks"];
    if (Array.isArray(rawChunks) && rawChunks.length > 0) {
      const items: KnowledgeItem[] = [];
      for (const [index, rawChunk] of rawChunks.entries()) {
        if (typeof rawChunk !== "object" || rawChunk === null) continue;
        const chunk = rawChunk as Record<string, unknown>;
        const content = typeof chunk["text"] === "string" ? chunk["text"] : "";
        if (!content) continue;
        const hash = typeof chunk["contentHash"] === "string"
          ? chunk["contentHash"]
          : createHash("sha256").update(content).digest("hex");
        if (seenChunkHashes.has(hash)) continue;
        seenChunkHashes.add(hash);
        const ordinal = typeof chunk["ordinal"] === "number" && Number.isInteger(chunk["ordinal"])
          ? chunk["ordinal"]
          : index;
        items.push({
          id: `${sourceId}#chunk-${ordinal}`,
          type: sourceType === "github" ? "example" : sourceType === "nixpkgs" ? "package" : "pattern",
          title: rawChunks.length > 1 ? `${title} (part ${ordinal + 1}/${rawChunks.length})` : title,
          content,
          source,
          score: 0,
          metadata: {
            sourceId,
            chunkIndex: ordinal,
            fetchedAt,
            url: source,
            revision,
            sourceType,
            contentHash: hash,
          },
        });
      }
      return items;
    }

    if (typeof data["content"] !== "string" || data["content"].length === 0) return [];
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

    const items: KnowledgeItem[] = [];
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
          fetchedAt,
          url: data["url"],
        },
      });
    });
    return items;
  }
}
