import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VectorStore } from "../../../src/core/vector-store.js";
import { KnowledgeItem } from "../../../src/core/types.js";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

describe("VectorStore", () => {
  let store: VectorStore;
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-vs-test-"));
    store = new VectorStore({
      dataDir: tempDir,
      dimension: 768,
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
    expect(() => new VectorStore({ dataDir: tempDir, dimension: 768 })).toThrow("Unable to load vector store");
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