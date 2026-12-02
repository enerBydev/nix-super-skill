// Embedding generation pipeline using nomic-embed-text-v1 (local)

import { KnowledgeItem } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";

const logger = getLogger();

export interface EmbeddingConfig {
  model: string; // "nomic-embed-text-v1"
  chunkSize: number;
  chunkOverlap: number;
  batchSize: number;
}

let embedder: any = null;

export function isEmbedderLoaded(): boolean {
  return embedder !== null;
}

export async function getEmbedder(model: string = "nomic-embed-text-v1"): Promise<any> {
  if (!embedder) {
    logger.info({ model }, "Loading embedding model...");
    const { pipeline } = await import("@xenova/transformers");
    embedder = await pipeline("feature-extraction", `Xenova/${model}`, {
      quantized: true, // Use quantized for speed
    });
    logger.info("Embedding model loaded");
  }
  return embedder;
}

export function chunkText(text: string, chunkSize: number, overlap: number): string[] {
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError("chunkSize must be a positive integer");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new RangeError("overlap must be an integer between 0 and chunkSize - 1");
  }

  const chunks: string[] = [];
  let start = 0;

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start += chunkSize - overlap;
  }

  return chunks;
}

export async function generateEmbeddings(
  texts: string[],
  config: EmbeddingConfig
): Promise<number[][]> {
  return withSpan("embedding.generate", async (_span) => {
    const embedder = await getEmbedder(config.model);
    const embeddings: number[][] = [];

    // Process in batches
    for (let i = 0; i < texts.length; i += config.batchSize) {
      const batch = texts.slice(i, i + config.batchSize);
      const outputs = await embedder(batch, { pooling: "mean", normalize: true });

      for (const output of outputs) {
        embeddings.push(Array.from(output.data) as number[]);
      }
    }

    return embeddings;
  });
}

export async function embedKnowledgeItems(
  items: KnowledgeItem[],
  config: EmbeddingConfig
): Promise<KnowledgeItem[]> {
  return withSpan("embedding.embed_items", async (_span) => {
    // Prepare texts: title + content for better retrieval
    const texts = items.map((item) => `${item.title}\n\n${item.content}`);

    const embeddings = await generateEmbeddings(texts, config);

    return items.map((item, i) => ({
      ...item,
      metadata: {
        ...item.metadata,
        embedding: embeddings[i],
      },
    }));
  });
}