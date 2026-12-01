// Vector store using in-memory Map (MVP) with optional sqlite-vec backend

import { KnowledgeItem } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";

const logger = getLogger();

export interface VectorStoreConfig {
  dataDir: string;
  dimension: number; // nomic-embed-text = 768
}

export class VectorStore {
  private items: Map<string, KnowledgeItem> = new Map();

  constructor(_config: VectorStoreConfig) {
    logger.info("Using in-memory vector store (MVP)");
  }

  async upsert(items: KnowledgeItem[]): Promise<void> {
    return withSpan("vector.upsert", async (_span) => {
      for (const item of items) {
        this.items.set(item.id, item);
      }
    });
  }

  async search(
    queryEmbedding: number[],
    options: { k?: number; filter?: { type?: string } } = {}
  ): Promise<KnowledgeItem[]> {
    return withSpan("vector.search", async (_span) => {
      const k = options.k ?? 10;
      const filterType = options.filter?.type;

      let results = Array.from(this.items.values());

      // Filter by type if specified
      if (filterType) {
        results = results.filter((r) => r.type === filterType);
      }

      // Compute cosine similarity for ranking
      const scored = results
        .map((item) => {
          const embedding = item.metadata["embedding"] as number[] | undefined;
          let similarity = 0;
          if (embedding && embedding.length === queryEmbedding.length) {
            similarity = this.cosineSimilarity(queryEmbedding, embedding);
          }
          return { ...item, score: similarity };
        })
        .filter((r) => r.score > 0.1)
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
    for (const id of ids) {
      this.items.delete(id);
    }
  }

  async count(): Promise<number> {
    return this.items.size;
  }

  close(): void {
    this.items.clear();
  }
}