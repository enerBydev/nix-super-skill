import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VectorStore } from "../../src/core/vector-store.js";
import { GraphDB } from "../../src/core/graph-db.js";
import { KnowledgeGraph } from "../../src/core/knowledge-graph.js";
import { KnowledgeItem } from "../../src/core/types.js";
import { mkdtemp, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
const embedderAvailable = true;

describe("KnowledgeGraph Integration", () => {
  let kg: KnowledgeGraph;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-kg-test-"));
    
    const vectorStore = new VectorStore({
      dataDir: tempDir,
      dimension: 768,
    });
    
    const graphDb = new GraphDB({ dataDir: tempDir });
    
    kg = new KnowledgeGraph(vectorStore, graphDb, {
      model: "nomic-embed-text-v1",
      chunkSize: 512,
      chunkOverlap: 50,
      batchSize: 32,
    });

    // Index some test items
    const testItems: KnowledgeItem[] = [
      {
        id: "opt-postgresql",
        type: "option",
        title: "services.postgresql.enable",
        content: "Enable PostgreSQL database service",
        source: "nixos-options",
        score: 0,
        metadata: {
          optionName: "services.postgresql.enable",
          optionType: "boolean",
          module: "services/postgresql",
          file: "nixos/modules/services/databases/postgresql.nix",
          embedding: new Array(768).fill(0.8),
        },
      },
      {
        id: "pkg-postgresql",
        type: "package",
        title: "postgresql",
        content: "PostgreSQL relational database",
        source: "nixpkgs",
        score: 0,
        metadata: {
          packageName: "postgresql",
          version: "15.0",
          embedding: new Array(768).fill(0.7),
        },
      },
      {
        id: "mod-postgresql",
        type: "module",
        title: "postgresql module",
        content: "PostgreSQL NixOS module",
        source: "nixos-modules",
        score: 0,
        metadata: {
          moduleName: "services/postgresql",
          file: "nixos/modules/services/databases/postgresql.nix",
          embedding: new Array(768).fill(0.6),
        },
      },
    ];

    await kg.indexItems(testItems);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it.skipIf(!embedderAvailable)("should query knowledge graph successfully", async () => {
    const result = await kg.query({
      question: "How to enable PostgreSQL?",
      type: "option",
      limit: 5,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.results.length).toBeGreaterThan(0);
      expect(result.data.query).toBe("How to enable PostgreSQL?");
      expect(result.data.tookMs).toBeGreaterThanOrEqual(0);
      expect(result.data.mode).toBe("hybrid");
      expect(result.data.results.some((item) => (item.metadata["rankSources"] as string[]).includes("graph"))).toBe(true);
    }
  });

  it.skipIf(!embedderAvailable)("should query without type filter", async () => {
    const result = await kg.query({
      question: "database",
      limit: 10,
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.results.length).toBeGreaterThan(0);
    }
  });

  it("should expand graph from node", async () => {
    const result = await kg.graph({
      nodeId: "opt-postgresql",
      depth: 1,
    });

    expect(result.success).toBe(true);
  });

  it("should trace option dependencies", async () => {
    const result = await kg.traceOption("services.postgresql.enable");
    expect(result.success).toBe(true);
  });
});