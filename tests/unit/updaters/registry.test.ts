import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphDB } from "../../../src/core/graph-db.js";
import { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { VectorStore } from "../../../src/core/vector-store.js";
import { UpdaterConfig, UpdaterRegistry } from "../../../src/updaters/index.js";
import { scheduler } from "../../../src/updaters/scheduler.js";
import { GITHUB_MINING_JOB, NIXPKGS_MINING_JOB } from "../../../src/updaters/source-mining.js";

let cacheDir: string;
let vectorStore: VectorStore;
let graphDb: GraphDB;
let knowledgeGraph: KnowledgeGraph;

const packages = {
  "pkgs.hello": {
    name: "hello",
    version: "2.12",
    description: "A program that prints a greeting",
    platforms: ["x86_64-linux"],
    maintainers: [],
  },
};

function config(mining?: UpdaterConfig["mining"]): UpdaterConfig {
  return {
    docs: { sources: [] },
    wiki: { url: "http://127.0.0.1:1/w", pages: [] },
    cacheDir,
    embeddings: { batchSize: 32 },
    mining,
  };
}

beforeEach(async () => {
  scheduler.clear();
  cacheDir = await mkdtemp(join(tmpdir(), "updater-registry-"));
  vectorStore = new VectorStore({ dataDir: cacheDir, dimension: 768 });
  graphDb = new GraphDB({ dataDir: cacheDir });
  knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: "test-model",
    chunkSize: 512,
    chunkOverlap: 50,
    batchSize: 32,
  });
});

afterEach(async () => {
  scheduler.clear();
  vectorStore.close();
  graphDb.close();
  await rm(cacheDir, { recursive: true, force: true });
});

describe("UpdaterRegistry source mining", () => {
  it("registers and runs configured mining jobs through the scheduler", async () => {
    const registry = new UpdaterRegistry(config({
      cacheDir,
      nixpkgs: {
        channel: "nixos-unstable",
        revision: "rev1",
        search: async () => ({ success: true, data: packages }),
      },
    }), knowledgeGraph);

    registry.initialize();
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)).toBeDefined();

    await registry.runJobNow(NIXPKGS_MINING_JOB);
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)?.runCount).toBe(1);
    expect(await readdir(join(cacheDir, "nixpkgs", "nixos-unstable", "documents"))).toHaveLength(1);
  });

  it("registers no mining jobs when mining is not configured", () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)).toBeUndefined();
    expect(scheduler.getJobStatus(GITHUB_MINING_JOB)).toBeUndefined();
  });

  it("does not register the removed legacy nixpkgs and GitHub jobs", () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();
    expect(scheduler.getJobStatus("nixpkgs-sync")).toBeUndefined();
    expect(scheduler.getJobStatus("github-examples")).toBeUndefined();
  });

  it("rejects unknown job names through the scheduler", async () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();
    await expect(registry.runJobNow("missing-job")).rejects.toThrow("Updater job not found: missing-job");
  });

  it("exposes scheduler status per registered job", () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();

    const status = registry.getStatus();
    expect(Object.keys(status).sort()).toEqual(["embedding-rebuild", "wiki-sync"]);
    expect(status["wiki-sync"]).toMatchObject({ runCount: 0, errorCount: 0 });
  });

  it("drives every registered updater on demand and propagates rebuild failures", async () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();

    // Wiki sync fails fast against the unreachable URL but still creates its
    // cache directory; the embedding rebuild then rejects because no documents
    // were cached. runAllNow must run the earlier updaters and surface the
    // rebuild error to the caller.
    await expect(registry.runAllNow()).rejects.toThrow(/No knowledge documents found/);
    expect(await readdir(cacheDir)).toEqual(expect.arrayContaining(["wiki"]));
  });

  it("rebuilds embeddings from cached documents on demand", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({
      source: "nixos-manual",
      url: "https://example.test/manual",
      content: "NixOS manual content",
    }));

    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();
    await expect(registry.runAllNow()).resolves.toBeUndefined();
  });

  it("runs the scheduled job closures through the scheduler", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({ source: "manual", content: "cached" }));

    const registry = new UpdaterRegistry({
      ...config(),
      docs: { sources: [{ name: "unreachable", url: "http://127.0.0.1:1/manual", type: "manual", updateInterval: "weekly" }] },
    }, knowledgeGraph);
    registry.initialize();

    // docs-sync and wiki-sync swallow their own fetch errors; embedding-rebuild
    // indexes the cached document. All three closures log their results.
    await expect(registry.runJobNow("docs-sync")).resolves.toBeUndefined();
    await expect(registry.runJobNow("wiki-sync")).resolves.toBeUndefined();
    await expect(registry.runJobNow("embedding-rebuild")).resolves.toBeUndefined();
    await expect(registry.runAllNow()).resolves.toBeUndefined();
    expect(scheduler.getJobStatus("embedding-rebuild")?.runCount).toBe(1);
  });

  it("runs mining jobs from runAllNow when mining is configured", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({ source: "manual", content: "cached" }));

    const registry = new UpdaterRegistry(config({
      cacheDir,
      nixpkgs: {
        channel: "nixos-unstable",
        revision: "rev1",
        search: async () => ({ success: true, data: packages }),
      },
    }), knowledgeGraph);
    registry.initialize();

    await expect(registry.runAllNow()).resolves.toBeUndefined();
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)?.runCount).toBe(1);
  });

  it("starts and stops the scheduler", () => {
    const registry = new UpdaterRegistry(config(), knowledgeGraph);
    registry.initialize();
    expect(() => registry.start()).not.toThrow();
    expect(() => registry.stop()).not.toThrow();
  });
});
