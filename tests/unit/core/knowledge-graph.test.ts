import { describe, expect, it, vi } from "vitest";
import { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import type { GraphDB } from "../../../src/core/graph-db.js";
import type { VectorStore } from "../../../src/core/vector-store.js";
import type { KnowledgeItem } from "../../../src/core/types.js";

const vectorResults: KnowledgeItem[] = Array.from({ length: 10 }, (_, index) => ({
  id: `item-${index}`,
  type: "option",
  title: `item ${index}`,
  content: `content ${index}`,
  source: "test",
  score: 1 - index / 10,
  metadata: {},
}));

function createKnowledgeGraph(queryDefaults: { topK?: number; graphDepth?: number } = {}) {
  const search = vi.fn(async () => vectorResults);
  const expand = vi.fn(async () => []);
  const vectorStore = { search } as unknown as VectorStore;
  const graphDb = { expand, isAvailable: () => true } as unknown as GraphDB;
  const knowledgeGraph = new KnowledgeGraph(
    vectorStore,
    graphDb,
    { model: "test-model", chunkSize: 512, chunkOverlap: 50, batchSize: 32 },
    queryDefaults
  );
  return { knowledgeGraph, search, expand };
}

describe("KnowledgeGraph query defaults", () => {
  it("uses the built-in defaults when no configuration is provided", async () => {
    const { knowledgeGraph, search, expand } = createKnowledgeGraph();

    const result = await knowledgeGraph.query({ question: "postgresql" });

    expect(result.success).toBe(true);
    expect(search).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ k: 10 }));
    expect(expand).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ depth: 2 }));
    if (result.success) expect(result.data.results).toHaveLength(10);
  });

  it("applies the configured topK and graphDepth", async () => {
    const { knowledgeGraph, search, expand } = createKnowledgeGraph({ topK: 3, graphDepth: 3 });

    const result = await knowledgeGraph.query({ question: "postgresql" });

    expect(result.success).toBe(true);
    expect(search).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ k: 3 }));
    expect(expand).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ depth: 3 }));
    if (result.success) expect(result.data.results).toHaveLength(3);
  });

  it("lets an explicit limit override the configured topK", async () => {
    const { knowledgeGraph, search } = createKnowledgeGraph({ topK: 3 });

    const result = await knowledgeGraph.query({ question: "postgresql", limit: 5 });

    expect(search).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ k: 5 }));
    if (result.success) expect(result.data.results).toHaveLength(5);
  });

  it("clamps graphDepth to the backend maximum", async () => {
    const { knowledgeGraph, expand } = createKnowledgeGraph({ graphDepth: 9 });

    await knowledgeGraph.query({ question: "postgresql" });

    expect(expand).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ depth: 4 }));
  });

  it("clamps graphDepth to at least one", async () => {
    const { knowledgeGraph, expand } = createKnowledgeGraph({ graphDepth: 0 });

    await knowledgeGraph.query({ question: "postgresql" });

    expect(expand).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({ depth: 1 }));
  });
});
