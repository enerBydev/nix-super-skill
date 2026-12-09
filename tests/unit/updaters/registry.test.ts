import { mkdtemp, readdir, rm } from "node:fs/promises";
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
});
