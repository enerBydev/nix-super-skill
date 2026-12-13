import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { GraphDB } from "../../../src/core/graph-db.js";
import { VectorStore } from "../../../src/core/vector-store.js";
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

describe("KnowledgeGraph lexical fallback", () => {
  let dataDir: string | undefined;
  let store: VectorStore | undefined;
  let graphDb: GraphDB | undefined;

  afterEach(async () => {
    store?.close();
    graphDb?.close();
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
    store = undefined;
    graphDb = undefined;
  });

  it("reports an explicit lexical mode when the query embedding cannot be used", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "knowledge-graph-fallback-"));
    // The embedder produces 768 dimensions, so a 4-dimension store rejects the
    // query embedding; the query must degrade instead of failing.
    store = new VectorStore({ dataDir, dimension: 4 });
    graphDb = new GraphDB({ dataDir });
    const knowledgeGraph = new KnowledgeGraph(store, graphDb, {
      model: "test-model",
      chunkSize: 512,
      chunkOverlap: 50,
      batchSize: 32,
    });
    await knowledgeGraph.indexItemsWithoutEmbeddings([
      {
        id: "postgresql-doc",
        type: "pattern",
        title: "PostgreSQL on NixOS",
        content: "services.postgresql.enable starts the database",
        source: "packaged:nix-knowledge/postgresql",
        score: 0,
        metadata: {},
      },
    ]);

    const result = await knowledgeGraph.query({ question: "postgresql nixos" });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.mode).toBe("lexical");
    expect(result.data.degradedReason).toBe("embedding_unavailable");
    expect(result.data.degradedDetail).toBeTruthy();
    expect(result.data.results.length).toBeGreaterThan(0);
    expect(result.data.results[0]?.metadata["rankSources"]).toEqual(["lexical"]);
  });
});
