import { describe, expect, it } from "vitest";
import { chunkText, createDocument, normalizeText, sha256 } from "../../../src/mining/content.js";

const provenance = {
  sourceType: "github" as const,
  sourceUrl: "https://github.com/example/repo",
  revision: "abc123",
  fetchedAt: "2026-01-01T00:00:00.000Z",
};

describe("normalizeText", () => {
  it("normalizes line endings and trailing whitespace", () => {
    expect(normalizeText("a\r\nb  \r\n")).toBe("a\nb\n");
    expect(normalizeText("")).toBe("");
  });
});

describe("sha256", () => {
  it("matches the known vector for abc", () => {
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("chunkText", () => {
  it("splits paragraphs without exceeding the limit", () => {
    const chunks = chunkText("one\n\ntwo\n\nthree", 7);
    expect(chunks).toEqual(["one", "two", "three"]);
    expect(chunks.every((chunk) => chunk.length <= 7)).toBe(true);
  });

  it("hard-splits oversized paragraphs with overlap", () => {
    expect(chunkText("abcdefghij", 4, 1)).toEqual(["abcd", "defg", "ghij"]);
  });

  it("is deterministic across line endings and trailing spaces", () => {
    expect(chunkText("a\n\nb", 10)).toEqual(chunkText("a\r\n\r\nb  ", 10));
  });

  it.each([0, -1, 1.5])("rejects invalid maxChars %s", (maxChars) => {
    expect(() => chunkText("abc", maxChars)).toThrow(RangeError);
  });

  it.each([-1, 4, 5, 1.5])("rejects invalid overlap %s", (overlap) => {
    expect(() => chunkText("abcdef", 4, overlap)).toThrow(RangeError);
  });
});

describe("createDocument", () => {
  it("creates stable document and chunk IDs", () => {
    const first = createDocument({ title: "doc", content: "hello\n\nworld", mimeType: "text/plain", provenance, maxChars: 8 });
    const second = createDocument({ title: "doc", content: "hello\r\n\r\nworld  ", mimeType: "text/plain", provenance, maxChars: 8 });
    expect(second.id).toBe(first.id);
    expect(second.chunks.map((chunk) => chunk.id)).toEqual(first.chunks.map((chunk) => chunk.id));
    expect(first.chunks.map((chunk) => chunk.ordinal)).toEqual([0, 1]);
  });

  it("keeps identity stable across revisions while content hashes track changes", () => {
    const base = createDocument({ title: "doc", content: "hello", mimeType: "text/plain", provenance, maxChars: 20 });
    const changedContent = createDocument({ title: "doc", content: "hello!", mimeType: "text/plain", provenance, maxChars: 20 });
    const changedRevision = createDocument({
      title: "doc",
      content: "hello",
      mimeType: "text/plain",
      provenance: { ...provenance, revision: "def456" },
      maxChars: 20,
    });
    expect(changedContent.id).toBe(base.id);
    expect(changedContent.contentHash).not.toBe(base.contentHash);
    expect(changedContent.chunks[0]?.id).not.toBe(base.chunks[0]?.id);
    expect(changedRevision.id).toBe(base.id);
    expect(changedRevision.contentHash).toBe(base.contentHash);
    expect(changedRevision.provenance.revision).toBe("def456");
  });

  it("prefers the canonical source identity over the revision-scoped URL", () => {
    const first = createDocument({
      title: "doc",
      content: "hello",
      mimeType: "text/plain",
      provenance: { ...provenance, sourceUrl: "https://github.com/example/repo/blob/abc123/a.md", sourceIdentity: "github:example/repo/a.md" },
      maxChars: 20,
    });
    const second = createDocument({
      title: "doc",
      content: "hello",
      mimeType: "text/plain",
      provenance: { ...provenance, revision: "def456", sourceUrl: "https://github.com/example/repo/blob/def456/a.md", sourceIdentity: "github:example/repo/a.md" },
      maxChars: 20,
    });
    const otherPath = createDocument({
      title: "doc",
      content: "hello",
      mimeType: "text/plain",
      provenance: { ...provenance, sourceIdentity: "github:example/repo/b.md" },
      maxChars: 20,
    });
    expect(second.id).toBe(first.id);
    expect(otherPath.id).not.toBe(first.id);
  });

  it("rejects empty content", () => {
    expect(() => createDocument({ title: "doc", content: " \r\n ", mimeType: "text/plain", provenance, maxChars: 20 })).toThrow(
      "Document content must not be empty"
    );
  });
});
