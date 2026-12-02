import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VectorStore } from "../../src/core/vector-store.js";
import { KnowledgeItem } from "../../src/core/types.js";

function embedding(activeIndex: number): number[] {
  return Array.from({ length: 768 }, (_, index) => index === activeIndex ? 1 : 0);
}

function item(id: string, activeIndex: number): KnowledgeItem {
  return {
    id,
    type: "package",
    title: id,
    content: `Documentation for ${id}`,
    source: "benchmark",
    score: 0,
    metadata: { embedding: embedding(activeIndex) },
  };
}

describe("Retrieval quality benchmarks", () => {
  let dataDir: string;
  let store: VectorStore;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), "retrieval-quality-"));
    store = new VectorStore({ dataDir, dimension: 768 });
    await store.upsert([
      item("relevant-a", 0),
      item("relevant-b", 0),
      item("other-c", 1),
      item("other-d", 2),
      item("other-e", 3),
    ]);
  });

  afterEach(async () => {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  });

  it("achieves recall@2 and precision@2 of 1 for a known-relevant query", async () => {
    const results = await store.search(embedding(0), { k: 2 });
    const relevant = new Set(["relevant-a", "relevant-b"]);
    const retrievedRelevant = results.filter((result) => relevant.has(result.id)).length;
    const precision = retrievedRelevant / results.length;
    const recall = retrievedRelevant / relevant.size;

    console.log(JSON.stringify({ benchmark: "retrieval-quality", retrieved: results.map((item) => item.id), precisionAt2: precision, recallAt2: recall }));
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });
});
