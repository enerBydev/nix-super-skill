// Packaged knowledge bootstrap end to end: a fresh data directory gets a real
// index from the documents shipped with the package, and concurrent processes
// bootstrap it exactly once.
//
// The multi-process case uses the lexical fallback (loadEmbedder rejects) so it
// needs no embedding model or network; the in-process case uses the test
// embedder mock like the rest of the suite.

import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { VectorStore } from "../../src/core/vector-store.js";
import { GraphDB } from "../../src/core/graph-db.js";
import { KnowledgeGraph } from "../../src/core/knowledge-graph.js";
import { KnowledgeBootstrap } from "../../src/core/knowledge-bootstrap.js";
import { createKnowledgeQueryTool } from "../../src/skills/nix-knowledge/tools/knowledge-query.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_KNOWLEDGE = resolve(HERE, "../../dist/knowledge");
const DIST = resolve(HERE, "../../dist");

const embedderConfig = { model: "nomic-embed-text-v1", chunkSize: 512, chunkOverlap: 50, batchSize: 32 };

function createGraph(dataDir: string): { store: VectorStore; graphDb: GraphDB; knowledgeGraph: KnowledgeGraph } {
  const store = new VectorStore({ dataDir, dimension: 768 });
  const graphDb = new GraphDB({ dataDir });
  const knowledgeGraph = new KnowledgeGraph(store, graphDb, embedderConfig);
  return { store, graphDb, knowledgeGraph };
}

describe("packaged knowledge bootstrap", () => {
  let dataDir: string | undefined;

  afterEach(async () => {
    if (dataDir) await rm(dataDir, { recursive: true, force: true });
    dataDir = undefined;
  });

  it("answers a PostgreSQL query from the packaged knowledge without network access", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "knowledge-bootstrap-integration-"));
    const { store, graphDb, knowledgeGraph } = createGraph(dataDir);
    try {
      const bootstrap = new KnowledgeBootstrap(knowledgeGraph, { dataDir, knowledgeDir: DIST_KNOWLEDGE });
      const result = await bootstrap.ensure();
      expect(result.status).toBe("bootstrapped");
      expect(result.chunksIndexed).toBeGreaterThan(0);
      expect(await store.count()).toBe(result.chunksIndexed);
      expect(graphDb.getStats().nodes).toBeGreaterThan(0);

      const query = await knowledgeGraph.query({ question: "how to configure postgresql in nixos", limit: 1000 });
      expect(query.success).toBe(true);
      if (!query.success) return;
      expect(query.data.results.length).toBeGreaterThan(0);
      expect(query.data.results.some((item) => /postgresql/i.test(item.source))).toBe(true);
      for (const item of query.data.results) expect(item.source.length).toBeGreaterThan(0);

      // The packaged index is what a fresh install queries: the second use is a
      // no-op and does not touch the stores.
      const second = await bootstrap.ensure();
      expect(second.status).toBe("already-bootstrapped");
      expect(await store.count()).toBe(result.chunksIndexed);
    } finally {
      store.close();
      graphDb.close();
    }
  }, 120000);

  it("makes the first PostgreSQL query work on a fresh data dir without a full index", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "knowledge-bootstrap-first-query-"));
    const { store, graphDb, knowledgeGraph } = createGraph(dataDir);
    try {
      const bootstrap = new KnowledgeBootstrap(knowledgeGraph, { dataDir, knowledgeDir: DIST_KNOWLEDGE });
      const tool = createKnowledgeQueryTool(knowledgeGraph, { bootstrap });

      const first = await tool.execute({ question: "how to configure postgresql in nixos" });

      expect(first.success).toBe(true);
      if (!first.success) return;
      const data = first.data as { results: Array<{ source: string }>; mode: string };
      expect(data.results.length).toBeGreaterThan(0);
      expect(data.results.some((item) => /postgresql/i.test(item.source))).toBe(true);
      const indexed = await store.count();
      expect(indexed).toBeGreaterThan(0);
      // Only the bounded slice is indexed, never the whole packaged corpus.
      expect(indexed).toBeLessThanOrEqual(12);
      expect(graphDb.getStats().nodes).toBe(indexed);

      const second = await tool.execute({ question: "how to configure postgresql in nixos" });
      expect(second.success).toBe(true);
      expect(await store.count()).toBe(indexed);
    } finally {
      store.close();
      graphDb.close();
    }
  }, 120000);

  it("bootstraps once when six processes open a fresh data directory together", async () => {
    dataDir = await mkdtemp(join(tmpdir(), "knowledge-bootstrap-multiprocess-"));
    const workers = 6;
    const startAt = Date.now() + 500;

    const childCode = `
      const { VectorStore } = await import(${JSON.stringify(pathToFileURL(join(DIST, "core", "vector-store.js")).href)});
      const { GraphDB } = await import(${JSON.stringify(pathToFileURL(join(DIST, "core", "graph-db.js")).href)});
      const { KnowledgeGraph } = await import(${JSON.stringify(pathToFileURL(join(DIST, "core", "knowledge-graph.js")).href)});
      const { KnowledgeBootstrap } = await import(${JSON.stringify(pathToFileURL(join(DIST, "core", "knowledge-bootstrap.js")).href)});
      while (Date.now() < ${startAt}) {}
      const dataDir = ${JSON.stringify(dataDir)};
      const store = new VectorStore({ dataDir, dimension: 768 });
      const graph = new GraphDB({ dataDir });
      const knowledgeGraph = new KnowledgeGraph(store, graph, { model: "offline-model", chunkSize: 512, chunkOverlap: 50, batchSize: 32 });
      const bootstrap = new KnowledgeBootstrap(knowledgeGraph, {
        dataDir,
        knowledgeDir: ${JSON.stringify(DIST_KNOWLEDGE)},
        model: "offline-model",
        loadEmbedder: async () => { throw new Error("offline test worker"); },
      });
      const result = await bootstrap.ensure();
      store.close();
      graph.close();
      process.stdout.write("\\nRESULT:" + JSON.stringify({ status: result.status, chunks: result.chunksIndexed }) + "\\n");
    `;

    const runChild = (): Promise<{ status: string; chunks: number }> =>
      new Promise((resolvePromise, reject) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", childCode], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
        child.on("error", reject);
        child.on("exit", (code) => {
          const match = /RESULT:(\{.*\})/.exec(stdout);
          if (code !== 0 || !match) {
            reject(new Error(`Worker exited with ${code}: ${stderr || stdout}`));
            return;
          }
          resolvePromise(JSON.parse(match[1]!));
        });
      });

    const results = await Promise.all(Array.from({ length: workers }, runChild));
    const winners = results.filter((result) => result.status === "bootstrapped");
    expect(winners).toHaveLength(1);
    expect(results.filter((result) => result.status === "already-bootstrapped")).toHaveLength(workers - 1);
    const chunks = winners[0]!.chunks;
    expect(chunks).toBeGreaterThan(0);

    const { store, graphDb } = createGraph(dataDir);
    try {
      expect(await store.count()).toBe(chunks);
      expect(graphDb.getStats().nodes).toBe(chunks);
      expect(existsSync(join(dataDir, "knowledge-bootstrap.json"))).toBe(true);
    } finally {
      store.close();
      graphDb.close();
    }
  }, 180000);
});
