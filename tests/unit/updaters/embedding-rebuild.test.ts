import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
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

  it("indexes nested mining documents with canonical chunks and provenance", async () => {
    const githubDir = join(cacheDir, "github", "o", "r", "documents");
    const nixpkgsDir = join(cacheDir, "nixpkgs", "nixos-unstable", "documents");
    await mkdir(githubDir, { recursive: true });
    await mkdir(nixpkgsDir, { recursive: true });
    await writeFile(join(githubDir, "doc1.json"), JSON.stringify({
      id: "doc1",
      title: "GitHub document",
      content: "must not be re-chunked when canonical chunks exist",
      provenance: {
        sourceType: "github",
        sourceUrl: "https://github.com/o/r/blob/rev/a.md",
        revision: "rev",
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
      metadata: { packages: ["postgresql"] },
      chunks: [
        { id: "c1", ordinal: 0, text: "```nix\n{ services.postgresql.enable = true; }\n```", contentHash: "hash-1" },
        { id: "c2", ordinal: 1, text: "prose without code", contentHash: "hash-2" },
      ],
    }));
    await writeFile(join(nixpkgsDir, "doc2.json"), JSON.stringify({
      id: "doc2",
      title: "Package document",
      provenance: {
        sourceType: "nixpkgs",
        sourceUrl: "https://github.com/NixOS/nixpkgs/blob/rev/pkg.nix",
        revision: "rev",
        fetchedAt: "2026-01-01T00:00:00.000Z",
      },
      metadata: { packageName: "postgresql", attributePath: "postgresql" },
      chunks: [{ id: "c3", ordinal: 0, text: "package metadata", contentHash: "hash-3" }],
    }));
    await writeFile(
      join(cacheDir, "github", "o", "r", "source-sync.json"),
      JSON.stringify({ schemaVersion: 1, source: "github:o/r", items: {} })
    );

    const rebuild = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 10,
    });
    await expect(rebuild.rebuildAll()).resolves.toEqual({
      documentsIndexed: 2,
      chunksIndexed: 3,
      mining: { documentsIndexed: 2, chunksIndexed: 3 },
    });

    const items = indexItems.mock.calls.flatMap(([batch]) => batch);
    expect(items.map((item) => item.id)).toEqual(["doc1#chunk-0", "doc1#chunk-1", "doc2#chunk-0"]);
    expect(items[0]?.source).toBe("https://github.com/o/r/blob/rev/a.md");
    expect(items[0]?.type).toBe("example");
    expect(items[1]?.type).toBe("pattern");
    expect(items[2]?.type).toBe("package");
    expect(items[0]?.metadata).toMatchObject({
      revision: "rev",
      path: "a.md",
      language: "Markdown",
      repoUrl: "https://github.com/o/r",
      packages: ["postgresql"],
      sourceUrl: "https://github.com/o/r/blob/rev/a.md",
    });
    expect(items[2]?.metadata["packageName"]).toBe("postgresql");
  });

  it("reports mining counts separately from docs/wiki and omits them when no mining documents exist", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    const githubDir = join(cacheDir, "github", "o", "r", "documents");
    await mkdir(githubDir, { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({ source: "manual", content: "docs text" }));
    await writeFile(join(githubDir, "doc.json"), JSON.stringify({
      id: "doc",
      title: "Mined",
      provenance: { sourceType: "github", sourceUrl: "https://github.com/o/r", revision: "rev", fetchedAt: "2026-01-01" },
      chunks: [{ ordinal: 0, text: "mined text", contentHash: "hash-mined" }],
    }));

    const withMining = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 10,
      chunkSize: 100,
      chunkOverlap: 0,
    });
    await expect(withMining.rebuildAll()).resolves.toEqual({
      documentsIndexed: 2,
      chunksIndexed: 2,
      mining: { documentsIndexed: 1, chunksIndexed: 1 },
    });

    await rm(join(cacheDir, "github"), { recursive: true, force: true });
    const docsOnly = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 10,
      chunkSize: 100,
      chunkOverlap: 0,
    });
    await expect(docsOnly.rebuildAll()).resolves.toEqual({ documentsIndexed: 1, chunksIndexed: 1 });
  });

  it("deduplicates canonical mining chunks against previously indexed text", async () => {
    await mkdir(join(cacheDir, "docs"), { recursive: true });
    const githubDir = join(cacheDir, "github", "o", "r", "documents");
    await mkdir(githubDir, { recursive: true });
    await writeFile(join(cacheDir, "docs", "manual.json"), JSON.stringify({ source: "manual", content: "same text" }));
    await writeFile(join(githubDir, "doc.json"), JSON.stringify({
      id: "doc",
      title: "Duplicate",
      provenance: { sourceType: "github", sourceUrl: "https://github.com/o/r", revision: "rev", fetchedAt: "2026-01-01" },
      chunks: [{ ordinal: 0, text: "same text", contentHash: createHash("sha256").update("same text").digest("hex") }],
    }));

    const rebuild = new EmbeddingRebuild({
      knowledgeGraph: { indexItems } as unknown as KnowledgeGraph,
      cacheDir,
      batchSize: 10,
      chunkSize: 100,
      chunkOverlap: 0,
    });
    await expect(rebuild.rebuildAll()).resolves.toEqual({ documentsIndexed: 1, chunksIndexed: 1 });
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
