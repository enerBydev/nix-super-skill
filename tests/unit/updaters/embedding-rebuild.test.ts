import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EmbeddingRebuild } from "../../../src/updaters/embedding-rebuild.js";
import { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { KnowledgeItem } from "../../../src/core/types.js";

describe("EmbeddingRebuild", () => {
  let cacheDir: string;
  const indexItems = vi.fn(async (_items: KnowledgeItem[]) => undefined);

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "embedding-rebuild-"));
    indexItems.mockClear();
  });

  afterEach(async () => {
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("chunks docs and wiki items and returns real counts", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    await mkdir(join(cacheDir, "wiki"), { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({
      source: "nixos-manual",
      url: "https://example.test/manual",
      type: "manual",
      content: "abcdefghij",
    }));
    await writeFile(join(cacheDir, "wiki", "Flakes.json"), JSON.stringify({
      title: "Flakes",
      url: "https://example.test/wiki/Flakes",
      content: "12345",
      lastModified: "2026-01-01",
    }));

    const rebuild = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 2,
      chunkSize: 4,
      chunkOverlap: 1,
    });
    await expect(rebuild.rebuildAll()).resolves.toEqual({ documentsIndexed: 2, chunksIndexed: 5 });

    const items = indexItems.mock.calls.flatMap(([batch]) => batch);
    expect(items.map((item) => item.id)).toContain("manual#chunk-0");
    expect(items.map((item) => item.id)).toContain("Flakes#chunk-0");
    expect(items.find((item) => item.id === "manual#chunk-1")?.content).toBe("defg");
    expect(items.find((item) => item.id === "Flakes#chunk-0")?.source).toBe("https://example.test/wiki/Flakes");
    expect(items.every((item) => typeof item.metadata["sourceId"] === "string")).toBe(true);
  });

  it("deduplicates identical chunks across sources", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    await mkdir(join(cacheDir, "wiki"), { recursive: true });
    const duplicate = { source: "duplicate", content: "same text" };
    await writeFile(join(cacheDir, "docs", "one.json"), JSON.stringify(duplicate));
    await writeFile(join(cacheDir, "wiki", "two.json"), JSON.stringify(duplicate));
    await writeFile(join(cacheDir, "wiki", "three.json"), JSON.stringify({ source: "other", content: "different text" }));

    const rebuild = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 2,
      chunkSize: 100,
      chunkOverlap: 0,
    });
    await expect(rebuild.rebuildAll()).resolves.toEqual({ documentsIndexed: 2, chunksIndexed: 2 });
  });

  it("fails instead of reporting success with no documents", async () => {
    const rebuild = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 2,
    });
    await expect(rebuild.rebuildAll()).rejects.toThrow("No knowledge documents found");
    expect(indexItems).not.toHaveBeenCalled();
  });
});
