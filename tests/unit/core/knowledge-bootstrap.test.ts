import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VectorStore } from "../../../src/core/vector-store.js";
import { GraphDB } from "../../../src/core/graph-db.js";
import { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { KnowledgeBootstrap } from "../../../src/core/knowledge-bootstrap.js";
import { createKnowledgeQueryTool } from "../../../src/skills/nix-knowledge/tools/knowledge-query.js";

const MODEL = "nomic-embed-text-v1";

let dataDir: string;
let knowledgeDir: string;
let vectorStore: VectorStore;
let graphDb: GraphDB;
let knowledgeGraph: KnowledgeGraph;

function offline(): Promise<never> {
  return Promise.reject(new Error("model unavailable offline"));
}

function bootstrap(overrides: { loadEmbedder?: () => Promise<unknown>; maxChunks?: number } = {}): KnowledgeBootstrap {
  return new KnowledgeBootstrap(knowledgeGraph, {
    dataDir,
    knowledgeDir,
    model: MODEL,
    chunkSize: 200,
    chunkOverlap: 20,
    ...(overrides.loadEmbedder ? { loadEmbedder: overrides.loadEmbedder } : {}),
    ...(overrides.maxChunks ? { maxChunks: overrides.maxChunks } : {}),
  });
}

async function writeKnowledge(files: Record<string, string>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    const path = join(knowledgeDir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, content);
  }
}

const postgresDoc = `# PostgreSQL on NixOS

PostgreSQL is available as the postgresql package. On NixOS enable the
database service with services.postgresql.enable = true; and create databases
with services.postgresql.ensureDatabases. Connect with psql.
`;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "knowledge-bootstrap-"));
  knowledgeDir = join(dataDir, "knowledge");
  await mkdir(knowledgeDir, { recursive: true });
  vectorStore = new VectorStore({ dataDir, dimension: 768 });
  graphDb = new GraphDB({ dataDir });
  knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: MODEL,
    chunkSize: 512,
    chunkOverlap: 50,
    batchSize: 32,
  });
});

afterEach(async () => {
  vectorStore.close();
  graphDb.close();
  vi.restoreAllMocks();
  await rm(dataDir, { recursive: true, force: true });
});

describe("KnowledgeBootstrap", () => {
  it("indexes packaged knowledge into the vector store and graph on a fresh data dir", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc, "nix-core/flakes.md": "# Flakes\n\nflake.nix pins inputs.\n" });

    const result = await bootstrap().ensure();

    expect(result.status).toBe("bootstrapped");
    expect(result.mode).toBe("embedded");
    expect(result.documentsIndexed).toBe(2);
    expect(result.chunksIndexed).toBeGreaterThan(0);
    expect(await vectorStore.count()).toBe(result.chunksIndexed);
    expect(graphDb.getStats().nodes).toBe(result.chunksIndexed);
  });

  it("makes a PostgreSQL query return results with sources", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc, "nix-core/flakes.md": "# Flakes\n\nflake.nix pins inputs.\n" });
    await bootstrap().ensure();

    const result = await knowledgeGraph.query({ question: "how to configure postgresql in nixos", limit: 20 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.results.length).toBeGreaterThan(0);
    expect(result.data.results.some((item) => item.source.includes("postgresql"))).toBe(true);
    for (const item of result.data.results) expect(item.source.length).toBeGreaterThan(0);
    // No relationships exist between packaged pattern nodes, so this must not
    // pretend to be a hybrid result.
    expect(result.data.mode).toBe("vector");
    expect(result.data.degradedReason).toBe("no_graph_matches");
  });

  it("bootstraps a bounded, relevant slice on the first query and not again after", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc, "nix-core/flakes.md": "# Flakes\n\nflake.nix pins inputs.\n" });
    const indexItems = vi.spyOn(knowledgeGraph, "indexItems");
    const tool = createKnowledgeQueryTool(knowledgeGraph, { bootstrap: bootstrap({ maxChunks: 4 }) });

    const first = await tool.execute({ question: "how to configure postgresql in nixos" });

    expect(first.success).toBe(true);
    if (first.success) {
      const data = first.data as { results: Array<{ source: string }>; mode: string };
      expect(data.results.length).toBeGreaterThan(0);
      expect(data.results.some((item) => item.source.includes("postgresql"))).toBe(true);
    }
    expect(indexItems).toHaveBeenCalledTimes(1);
    const indexed = indexItems.mock.calls.flatMap(([batch]) => batch as Array<{ metadata: Record<string, unknown> }>);
    expect(indexed.length).toBeLessThanOrEqual(4);
    expect(indexed.every((item) => item.metadata["path"]?.toString().includes("postgresql"))).toBe(true);
    expect(graphDb.getStats().nodes).toBeGreaterThan(0);

    const second = await tool.execute({ question: "how to configure postgresql in nixos" });

    expect(second.success).toBe(true);
    expect(indexItems).toHaveBeenCalledTimes(1);
  });

  it("does not reindex on the second call", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });
    expect((await bootstrap().ensure()).status).toBe("bootstrapped");
    const itemsAfterFirst = await vectorStore.count();
    const indexItems = vi.spyOn(knowledgeGraph, "indexItems");

    const second = await bootstrap().ensure();

    expect(second.status).toBe("already-bootstrapped");
    expect(second.chunksIndexed).toBe(0);
    expect(indexItems).not.toHaveBeenCalled();
    expect(await vectorStore.count()).toBe(itemsAfterFirst);
  });

  it("reindexes when the packaged content changes", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });
    await bootstrap().ensure();
    await writeKnowledge({ "nix-knowledge/postgresql.md": `${postgresDoc}\nAdditional note about pg_dump backups.\n` });

    expect((await bootstrap().ensure()).status).toBe("bootstrapped");
  });

  it("does not re-embed unchanged chunks after a partial refresh of changed content", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });
    // maxChunks 1 leaves most content unindexed, so the marker cannot match.
    expect((await bootstrap({ maxChunks: 1 }).ensure()).status).toBe("bootstrapped");
    await writeKnowledge({ "nix-knowledge/flakes.md": "# Flakes\n\nflake.nix pins inputs.\n" });

    const indexItems = vi.spyOn(knowledgeGraph, "indexItems");
    // The changed corpus is refreshed, but the already indexed chunk (same id,
    // same content hash, already embedded) is not embedded again.
    const result = await bootstrap({ maxChunks: 20 }).ensure();

    expect(result.status).toBe("bootstrapped");
    const reindexed = indexItems.mock.calls.flatMap(([batch]) => batch as Array<{ metadata: Record<string, unknown> }>);
    expect(reindexed.every((item) => item.metadata["contentHash"] !== undefined)).toBe(true);
    const stored = await vectorStore.stored(reindexed.map((item) => (item as { id: string }).id));
    expect(stored.every((item) => Array.isArray(item.metadata["embedding"]))).toBe(true);
  });

  it("stops indexing between embedding batches when the time budget is exhausted", async () => {
    // More items than one batch (32), and an already-expired deadline: the
    // first batch must run, the second must not start.
    const items = Array.from({ length: 40 }, (_, index) => ({
      id: `item-${index}`,
      type: "pattern" as const,
      title: `Item ${index}`,
      content: `content ${index}`,
      source: "test",
      score: 0,
      metadata: {},
    }));

    const result = await knowledgeGraph.indexItems(items, { deadline: Date.now() - 1 });

    expect(result.indexed).toBe(32);
    expect(result.remaining).toHaveLength(8);
    expect(await vectorStore.count()).toBe(32);
  });

  it("rebootstraps when the marker exists but the stores were cleared", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });
    await bootstrap().ensure();

    vectorStore.close();
    graphDb.close();
    await rm(join(dataDir, "vector-store.sqlite"), { force: true });
    await rm(join(dataDir, "vector-store.sqlite-wal"), { force: true });
    await rm(join(dataDir, "vector-store.sqlite-shm"), { force: true });
    await rm(join(dataDir, "graph.sqlite"), { force: true });
    await rm(join(dataDir, "graph.sqlite-wal"), { force: true });
    await rm(join(dataDir, "graph.sqlite-shm"), { force: true });
    vectorStore = new VectorStore({ dataDir, dimension: 768 });
    graphDb = new GraphDB({ dataDir });
    knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
      model: MODEL,
      chunkSize: 512,
      chunkOverlap: 50,
      batchSize: 32,
    });

    expect((await bootstrap().ensure()).status).toBe("bootstrapped");
    expect(await vectorStore.count()).toBeGreaterThan(0);
  });

  it("indexes lexically when embeddings are unavailable, without pretending they ran", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });

    const result = await bootstrap({ loadEmbedder: offline }).ensure();

    expect(result.status).toBe("bootstrapped");
    expect(result.mode).toBe("lexical");
    expect(result.reason).toMatch(/embeddings unavailable/);
    expect(await vectorStore.count()).toBeGreaterThan(0);
    expect(graphDb.getStats().nodes).toBeGreaterThan(0);

    const stored = await vectorStore.searchText("postgresql");
    expect(stored.length).toBeGreaterThan(0);
    expect(stored[0]?.metadata["embedding"]).toBeUndefined();
  });

  it("skips when no packaged knowledge is present", async () => {
    const result = await bootstrap().ensure();

    expect(result.status).toBe("skipped");
    expect(result.reason).toMatch(/no packaged knowledge documents/);
    expect(await vectorStore.count()).toBe(0);
  });

  it("bounds the number of indexed chunks", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc });

    const result = await bootstrap({ maxChunks: 1 }).ensure();

    expect(result.status).toBe("bootstrapped");
    expect(result.chunksIndexed).toBe(1);
    expect(await vectorStore.count()).toBe(1);
  });

  it("does not corrupt the stores when several bootstraps run concurrently", async () => {
    await writeKnowledge({ "nix-knowledge/postgresql.md": postgresDoc, "nix-core/flakes.md": "# Flakes\n\nflake.nix pins inputs.\n" });

    const instances = Array.from({ length: 4 }, () => {
      const store = new VectorStore({ dataDir, dimension: 768 });
      const graph = new GraphDB({ dataDir });
      const kg = new KnowledgeGraph(store, graph, { model: MODEL, chunkSize: 512, chunkOverlap: 50, batchSize: 32 });
      return { store, graph, bootstrap: new KnowledgeBootstrap(kg, { dataDir, knowledgeDir, model: MODEL, chunkSize: 200, chunkOverlap: 20 }) };
    });

    try {
      const results = await Promise.all(instances.map((instance) => instance.bootstrap.ensure()));
      expect(results.filter((result) => result.status === "bootstrapped")).toHaveLength(1);
      expect(results.filter((result) => result.status === "already-bootstrapped")).toHaveLength(3);
      const chunks = results.find((result) => result.status === "bootstrapped")!.chunksIndexed;
      expect(await vectorStore.count()).toBe(chunks);
      expect(graphDb.getStats().nodes).toBe(chunks);
    } finally {
      for (const instance of instances) {
        instance.store.close();
        instance.graph.close();
      }
    }
  });
});
