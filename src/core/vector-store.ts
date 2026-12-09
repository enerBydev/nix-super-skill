// Vector store with atomic JSON persistence and in-memory cosine search

import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { KnowledgeItem } from "./types.js";
import { getLogger } from "./logger.js";
import { withFileLock, FileLockOptions } from "./file-lock.js";
import { withSpan } from "./tracing.js";

const logger = getLogger();
const STORAGE_VERSION = 1;

/**
 * Historical similarity cutoff, kept as the default so existing callers keep
 * their current behavior. Lower it (down to -1) to surface weaker matches.
 */
export const DEFAULT_MIN_SCORE = 0.1;

export interface VectorStoreConfig {
  dataDir: string;
  dimension: number; // nomic-embed-text-v1 = 768
  /**
   * Cosine similarity cutoff applied by search, in the inclusive range -1..1.
   * Hits must score strictly greater than this value. Defaults to
   * DEFAULT_MIN_SCORE (0.1); use -1 to always return the top k.
   */
  minScore?: number;
  lockTimeoutMs?: number;
  lockStaleMs?: number;
  lockRetryMs?: number;
}

interface StoredVectorIndex {
  version: number;
  dimension: number;
  items: KnowledgeItem[];
}

export class VectorStore {
  private items: Map<string, KnowledgeItem> = new Map();
  private dimension: number;
  private dataDir: string;
  private filePath: string;
  private lockPath: string;
  private lockOptions: FileLockOptions;
  private minScore: number;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(config: VectorStoreConfig) {
    if (!Number.isInteger(config.dimension) || config.dimension <= 0) {
      throw new RangeError("dimension must be a positive integer");
    }
    this.dimension = config.dimension;
    this.dataDir = config.dataDir;
    this.filePath = join(config.dataDir, "vector-store.json");
    this.lockPath = join(config.dataDir, "vector-store.lock");
    this.lockOptions = {
      timeoutMs: config.lockTimeoutMs,
      staleMs: config.lockStaleMs,
      retryMs: config.lockRetryMs,
    };
    this.minScore = config.minScore ?? DEFAULT_MIN_SCORE;
    if (typeof this.minScore !== "number" || !Number.isFinite(this.minScore) || this.minScore < -1 || this.minScore > 1) {
      throw new RangeError("minScore must be a finite number between -1 and 1");
    }
    this.load();
    logger.info({ path: this.filePath, minScore: this.minScore }, "Using JSON-persistent vector store");
  }

  isPersistent(): boolean {
    return true;
  }

  async upsert(items: KnowledgeItem[]): Promise<void> {
    return withSpan("vector.upsert", async (_span) => {
      for (const item of items) {
        if (!item.id) throw new RangeError("Every knowledge item needs a non-empty id");
        const embedding = item.metadata["embedding"];
        if (embedding !== undefined) this.validateEmbedding(embedding, "item embedding");
      }
      return this.mutate((next) => {
        for (const item of items) next.set(item.id, item);
      });
    });
  }

  /**
   * Cosine-similarity search over the in-memory index, ordered by descending
   * similarity and truncated to k. Only hits with score strictly greater than
   * the configured minScore are returned (default 0.1). Items without a usable
   * embedding score 0, so they are excluded by any positive cutoff and can be
   * returned only when minScore is negative. Pass minScore: -1 to always
   * return the top k.
   */
  async search(
    queryEmbedding: number[],
    options: { k?: number; filter?: { type?: string } } = {}
  ): Promise<KnowledgeItem[]> {
    return withSpan("vector.search", async (_span) => {
      this.validateEmbedding(queryEmbedding, "queryEmbedding");
      const k = options.k ?? 10;
      if (!Number.isInteger(k) || k <= 0) throw new RangeError("k must be a positive integer");
      const filterType = options.filter?.type;

      let results = Array.from(this.items.values());
      if (filterType) results = results.filter((r) => r.type === filterType);

      const scored = results
        .map((item) => {
          const embedding = item.metadata["embedding"] as number[] | undefined;
          let similarity = 0;
          if (embedding && embedding.length === queryEmbedding.length) {
            similarity = this.cosineSimilarity(queryEmbedding, embedding);
          }
          return { ...item, score: similarity };
        })
        .filter((r) => r.score > this.minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, k);

      return scored;
    });
  }

  private cosineSimilarity(a: readonly number[], b: readonly number[]): number {
    if (a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      const bi = b[i];
      if (ai === undefined || bi === undefined) continue;
      dot += ai * bi;
      normA += ai * ai;
      normB += bi * bi;
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  async delete(ids: string[]): Promise<void> {
    return this.mutate((next) => {
      for (const id of ids) next.delete(id);
    });
  }

  async count(): Promise<number> {
    return this.items.size;
  }

  close(): void {
    this.items.clear();
  }

  private validateEmbedding(value: unknown, name: string): asserts value is number[] {
    if (!Array.isArray(value) || value.length !== this.dimension || value.some((entry) => typeof entry !== "number" || !Number.isFinite(entry))) {
      throw new RangeError(`${name} must contain exactly ${this.dimension} finite numbers`);
    }
  }

  private load(): void {
    let parsed: StoredVectorIndex;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as StoredVectorIndex;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw new Error(`Unable to load vector store ${this.filePath}: ${(error as Error).message}`);
    }

    if (parsed.version !== STORAGE_VERSION || parsed.dimension !== this.dimension || !Array.isArray(parsed.items)) {
      throw new Error(`Incompatible vector store ${this.filePath}: expected version ${STORAGE_VERSION} and dimension ${this.dimension}`);
    }
    for (const item of parsed.items) {
      if (!item.id) throw new Error(`Invalid knowledge item in ${this.filePath}: missing id`);
      const embedding = item.metadata?.["embedding"];
      if (embedding !== undefined) this.validateEmbedding(embedding, `embedding for ${item.id}`);
      this.items.set(item.id, item);
    }
  }

  private reload(): void {
    this.items.clear();
    this.load();
  }

  private mutate(change: (items: Map<string, KnowledgeItem>) => void): Promise<void> {
    const operation = this.mutationQueue.then(async () => {
      await withFileLock(this.lockPath, async () => {
        // Reload inside the lock so a concurrent process's committed items are not overwritten.
        this.reload();
        const next = new Map(this.items);
        change(next);
        await this.persist(next);
        this.items = next;
      }, this.lockOptions);
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  private async persist(items: Map<string, KnowledgeItem>): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const document: StoredVectorIndex = {
      version: STORAGE_VERSION,
      dimension: this.dimension,
      items: Array.from(items.values()),
    };
    try {
      await writeFile(tempPath, JSON.stringify(document), { flag: "wx" });
      await rename(tempPath, this.filePath);
    } finally {
      await rm(tempPath, { force: true });
    }
  }
}
