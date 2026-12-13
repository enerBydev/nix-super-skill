import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DEFAULT_MIN_SCORE, VectorStore } from "../../../src/core/vector-store.js";
import { KnowledgeItem } from "../../../src/core/types.js";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const DIMENSION = 768;

function queryEmbedding(): number[] {
  const query = new Array(DIMENSION).fill(0);
  query[0] = 1;
  return query;
}

// Unit vector whose cosine similarity with queryEmbedding() is `similarity`.
function embeddingAt(similarity: number): number[] {
  const embedding = new Array(DIMENSION).fill(0);
  embedding[0] = similarity;
  embedding[1] = Math.sqrt(1 - similarity * similarity);
  return embedding;
}

function itemWith(id: string, embedding: number[]): KnowledgeItem {
  return {
    id,
    type: "package",
    title: id,
    content: id,
    source: "test",
    score: 0,
    metadata: { embedding },
  };
}

describe("VectorStore", () => {
  let store: VectorStore;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-vs-test-"));
    store = new VectorStore({
      dataDir: tempDir,
      dimension: DIMENSION,
    });
  });

  afterEach(async () => {
    store.close();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("should upsert and search items", async () => {
    const items: KnowledgeItem[] = [
      {
        id: "item1",
        type: "package",
        title: "postgresql",
        content: "PostgreSQL database server",
        source: "nixpkgs",
        score: 0,
        metadata: { embedding: new Array(768).fill(0.1) },
      },
      {
        id: "item2",
        type: "option",
        title: "services.postgresql.enable",
        content: "Enable PostgreSQL service",
        source: "nixos-options",
        score: 0,
        metadata: { embedding: new Array(768).fill(0.2) },
      },
    ];

    await store.upsert(items);
    expect(await store.count()).toBe(2);

    const results = await store.search(new Array(768).fill(0.1), { k: 5 });
    expect(results.length).toBeGreaterThan(0);
  });

  it("should filter by type", async () => {
    const items: KnowledgeItem[] = [
      {
        id: "pkg1",
        type: "package",
        title: "nginx",
        content: "Web server",
        source: "nixpkgs",
        score: 0,
        metadata: { embedding: new Array(768).fill(0.5) },
      },
      {
        id: "opt1",
        type: "option",
        title: "services.nginx.enable",
        content: "Enable nginx",
        source: "nixos-options",
        score: 0,
        metadata: { embedding: new Array(768).fill(0.1) },
      },
    ];

    await store.upsert(items);

    const packageResults = await store.search(new Array(768).fill(0.5), {
      k: 5,
      filter: { type: "package" },
    });
    expect(packageResults.length).toBeGreaterThan(0);
    expect(packageResults.every((r) => r.type === "package")).toBe(true);
  });

  it("should reject invalid query embeddings and limits", async () => {
    await expect(store.search([1, 2])).rejects.toThrow(RangeError);
    await expect(store.search(new Array(768).fill(Number.NaN))).rejects.toThrow(RangeError);
    await expect(store.search(new Array(768).fill(0.1), { k: 0 })).rejects.toThrow(RangeError);
  });

  it("keeps the historical 0.1 cutoff as the default", async () => {
    await store.upsert([itemWith("strong", embeddingAt(0.5)), itemWith("weak", embeddingAt(0.05))]);

    const results = await store.search(queryEmbedding(), { k: 10 });

    expect(DEFAULT_MIN_SCORE).toBe(0.1);
    expect(results.map((result) => result.id)).toEqual(["strong"]);
  });

  it("excludes hits at or below a configured minScore and keeps stronger ones", async () => {
    await store.upsert([
      itemWith("below", embeddingAt(0.15)),
      itemWith("above", embeddingAt(0.5)),
    ]);
    const configured = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore: 0.2 });
    try {
      const results = await configured.search(queryEmbedding(), { k: 10 });
      expect(results.map((result) => result.id)).toEqual(["above"]);
    } finally {
      configured.close();
    }
  });

  it("returns the top k without a cutoff when minScore is -1", async () => {
    await store.upsert([
      itemWith("strong", embeddingAt(0.5)),
      itemWith("weak", embeddingAt(0.05)),
      itemWith("orthogonal", embeddingAt(0)),
    ]);
    const uncut = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore: -1 });
    try {
      const results = await uncut.search(queryEmbedding(), { k: 2 });
      expect(results.map((result) => result.id)).toEqual(["strong", "weak"]);
    } finally {
      uncut.close();
    }
  });

  it("treats minScore as a strict lower bound", async () => {
    await store.upsert([itemWith("target", embeddingAt(0.25))]);
    const uncut = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore: -1 });
    let score: number;
    try {
      const [hit] = await uncut.search(queryEmbedding(), { k: 1 });
      expect(hit?.id).toBe("target");
      score = hit!.score;
    } finally {
      uncut.close();
    }

    const atCutoff = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore: score });
    const belowCutoff = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore: score - 1e-9 });
    try {
      expect(await atCutoff.search(queryEmbedding(), { k: 1 })).toEqual([]);
      expect((await belowCutoff.search(queryEmbedding(), { k: 1 })).map((result) => result.id)).toEqual(["target"]);
    } finally {
      atCutoff.close();
      belowCutoff.close();
    }
  });

  it("rejects an invalid minScore", () => {
    for (const minScore of [Number.NaN, Number.POSITIVE_INFINITY, -1.5, 1.5]) {
      expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, minScore })).toThrow(RangeError);
    }
  });

  it("searches stored items lexically without embeddings", async () => {
    await store.upsert([
      {
        id: "pg",
        type: "pattern",
        title: "PostgreSQL on NixOS",
        content: "Enable services.postgresql.enable and create databases",
        source: "packaged:nix-knowledge/postgresql",
        score: 0,
        metadata: {},
      },
      {
        id: "nginx",
        type: "pattern",
        title: "nginx web server",
        content: "services.nginx.enable starts the web server",
        source: "packaged:nix-nixos/nginx",
        score: 0,
        metadata: {},
      },
    ]);

    const results = await store.searchText("PostgreSQL");
    expect(results.map((result) => result.id)).toEqual(["pg"]);
    expect(results[0]?.score).toBeGreaterThan(0);

    expect(await store.searchText("postgresql", { filter: { type: "package" } })).toEqual([]);
    expect(await store.searchText("   ")).toEqual([]);
  });

  it("should reject invalid item embeddings", async () => {
    const item: KnowledgeItem = {
      id: "invalid",
      type: "package",
      title: "invalid",
      content: "invalid embedding",
      source: "test",
      score: 0,
      metadata: { embedding: new Array(768).fill(Number.NaN) },
    };
    await expect(store.upsert([item])).rejects.toThrow(RangeError);
    expect(await store.count()).toBe(0);
  });

  it("should persist items across restarts", async () => {
    const item: KnowledgeItem = {
      id: "persistent",
      type: "package",
      title: "persistent package",
      content: "stored on disk",
      source: "test",
      score: 0,
      metadata: { embedding: new Array(768).fill(0.25) },
    };
    await store.upsert([item]);
    store.close();

    store = new VectorStore({ dataDir: tempDir, dimension: 768 });
    expect(await store.count()).toBe(1);
    const results = await store.search(new Array(768).fill(0.25), { k: 1 });
    expect(results[0]?.id).toBe("persistent");
  });

  it("should reject a corrupt persistent index", async () => {
    await writeFile(join(tempDir, "vector-store.json"), "not json");
    expect(() => new VectorStore({ dataDir: tempDir, dimension: 768, backend: "json" })).toThrow(
      "Unable to load vector store"
    );
  });

  it("should serialize concurrent mutations", async () => {
    const makeItem = (id: string): KnowledgeItem => ({
      id,
      type: "package",
      title: id,
      content: id,
      source: "test",
      score: 0,
      metadata: { embedding: new Array(768).fill(0.1) },
    });
    await Promise.all([store.upsert([makeItem("one")]), store.upsert([makeItem("two")])]);
    expect(await store.count()).toBe(2);

    store = new VectorStore({ dataDir: tempDir, dimension: 768 });
    expect(await store.count()).toBe(2);
  });

  it("should serialize writes across two store instances", async () => {
    const second = new VectorStore({ dataDir: tempDir, dimension: 768 });
    const makeItem = (id: string): KnowledgeItem => ({
      id,
      type: "package",
      title: id,
      content: id,
      source: "test",
      score: 0,
      metadata: { embedding: new Array(768).fill(0.1) },
    });

    await Promise.all([
      store.upsert([makeItem("one")]),
      second.upsert([makeItem("two")]),
      store.upsert([makeItem("three")]),
      second.upsert([makeItem("four")]),
    ]);
    second.close();

    const reopened = new VectorStore({ dataDir: tempDir, dimension: 768 });
    expect(await reopened.count()).toBe(4);
    reopened.close();
  });

  it("should delete items", async () => {
    const items: KnowledgeItem[] = [
      {
        id: "temp-item",
        type: "package",
        title: "temp",
        content: "temporary",
        source: "test",
        score: 0,
        metadata: { embedding: new Array(768).fill(0.3) },
      },
    ];

    await store.upsert(items);
    expect(await store.count()).toBe(1);

    await store.delete(["temp-item"]);
    expect(await store.count()).toBe(0);
  });
});