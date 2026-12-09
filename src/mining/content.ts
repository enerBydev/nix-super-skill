import { createHash } from "node:crypto";
import { Provenance, SourceChunk, SourceDocument } from "./types.js";

export function normalizeText(text: string): string {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();
  return normalized.length > 0 ? `${normalized}\n` : "";
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Canonical, revision-free identity of a source item.
 *
 * Identity is `sourceType` + a stable source identity (GitHub repository+path,
 * nixpkgs channel+attribute path), never the commit or channel revision, so a
 * new revision keeps the same document ID. `contentHash` decides whether the
 * item is unchanged or updated; the revision stays provenance metadata.
 */
export function canonicalSourceIdentity(provenance: Provenance): string {
  const base = (provenance.sourceIdentity ?? provenance.sourceUrl).replace(/\/+$/, "");
  return [provenance.sourceType, base].join("\u0000");
}

export function createDocumentId(provenance: Provenance): string {
  return sha256(canonicalSourceIdentity(provenance));
}

export function createChunkId(documentId: string, ordinal: number, text: string): string {
  return sha256(`${documentId}\u0000${ordinal}\u0000${text}`);
}

export function chunkText(text: string, maxChars: number, overlap = 0): string[] {
  if (!Number.isInteger(maxChars) || maxChars <= 0) {
    throw new RangeError("maxChars must be a positive integer");
  }
  if (!Number.isInteger(overlap) || overlap < 0 || overlap >= maxChars) {
    throw new RangeError("overlap must be an integer between 0 and maxChars - 1");
  }

  const normalized = normalizeText(text);
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const chunks: string[] = [];
  let current = "";

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = "";
      }
      let start = 0;
      while (start < paragraph.length) {
        const end = Math.min(start + maxChars, paragraph.length);
        chunks.push(paragraph.slice(start, end));
        if (end === paragraph.length) break;
        start += maxChars - overlap;
      }
      continue;
    }

    const candidate = current ? `${current}\n\n${paragraph}` : paragraph;
    if (candidate.length > maxChars) {
      chunks.push(current);
      current = paragraph;
    } else {
      current = candidate;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export function createDocument(options: {
  title: string;
  content: string;
  mimeType: string;
  provenance: Provenance;
  metadata?: Record<string, unknown>;
  maxChars: number;
  overlap?: number;
}): SourceDocument {
  const content = normalizeText(options.content);
  if (!content) throw new Error("Document content must not be empty");

  const contentHash = sha256(content);
  const id = createDocumentId(options.provenance);
  const chunks: SourceChunk[] = chunkText(content, options.maxChars, options.overlap).map((text, ordinal) => ({
    id: createChunkId(id, ordinal, text),
    documentId: id,
    ordinal,
    text,
    contentHash: sha256(text),
  }));

  return {
    id,
    title: options.title,
    content,
    mimeType: options.mimeType,
    provenance: options.provenance,
    ...(options.metadata ? { metadata: options.metadata } : {}),
    contentHash,
    chunks,
  };
}
