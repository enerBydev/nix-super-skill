import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VectorStore } from "../../../src/core/vector-store.js";
import { KnowledgeItem } from "../../../src/core/types.js";
import { mkdtemp, rm } from "fs/promises";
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