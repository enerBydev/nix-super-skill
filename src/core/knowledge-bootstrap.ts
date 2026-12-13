// Knowledge bootstrap: index the knowledge documents shipped with this package
// so the knowledge tools return real results on a fresh install.
//
// The documents are plain markdown files under <packageRoot>/knowledge (copied
// from src/skills/*/knowledge by scripts/copy-assets.mjs). They are chunked with
// the same chunkText used by the embedding pipeline and indexed through the
// existing KnowledgeGraph (embedding pipeline -> vector store + graph database),
// so this is not a parallel indexing system.
//
// Two entry points:
// - ensureForQuery(): used by nix.knowledge.query on every call. It indexes at
//   most a small, deterministic slice of the packaged chunks that lexically
//   match the question and are not indexed yet, so first use stays fast and
//   bounded while the index grows as topics are asked about.
// - ensure(): used by `nix-super-skill knowledge` to build the complete index.
//
// Both are:
// - offline-capable: they only read files inside this package. With the
//   embedding model available they build a semantic index; without it (offline,
//   no cached model) they index the same items without embeddings and queries
//   fall back to lexical search, reported explicitly as degraded.
// - idempotent: already-indexed chunk ids are skipped, and a marker records the
//   packaged-content fingerprint and mode.
// - concurrency-safe: the work happens under a dedicated cross-process file lock
//   and the store is re-checked after the lock is acquired.
// - bounded: file count, file size, total bytes, chunk count per call, and a
//   time budget are capped, and a failure never prevents the server from
//   starting.

import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { getLogger } from "./logger.js";
import { withFileLock } from "./file-lock.js";
import { KnowledgeGraph } from "./knowledge-graph.js";
import { chunkText, getEmbedder, isEmbedderLoaded } from "./embedding-pipeline.js";
import { lexicalScore, lexicalTerms } from "./lexical.js";
import { KnowledgeItem } from "./types.js";

const logger = getLogger();

/**
 * Directory of the packaged knowledge documents. scripts/copy-assets.mjs copies
 * src/skills/<skill>/knowledge into dist/knowledge/<skill>, and this module
 * resolves it relative to itself (dist/core -> dist/knowledge) like the
 * pipeline and template directories.
 */
export const DEFAULT_KNOWLEDGE_DIR = fileURLToPath(new URL("../knowledge/", import.meta.url));

/** Marker recording the packaged-content fingerprint and the last bootstrap mode. */
export const BOOTSTRAP_MARKER_FILE = "knowledge-bootstrap.json";

/** Dedicated lock so the bootstrap never contends with the store/migration locks. */
export const BOOTSTRAP_LOCK_FILE = "knowledge-bootstrap.lock";

/** How the index was built: with embeddings, or lexical-only because they were unavailable. */
export type KnowledgeBootstrapMode = "embedded" | "lexical";

export type KnowledgeBootstrapStatus = "bootstrapped" | "already-bootstrapped" | "skipped" | "failed";

export interface KnowledgeBootstrapConfig {
  /** Data directory shared with the vector store and graph database. */
  dataDir: string;
  /** Knowledge document directory (defaults to the packaged dist/knowledge). */
  knowledgeDir?: string;
  /** Embeddings model name; defaults to nomic-embed-text-v1. */
  model?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  /** Maximum number of packaged files examined. */
  maxFiles?: number;
  /** Maximum size of one packaged file in bytes. */
  maxFileBytes?: number;
  /** Maximum total size of all packaged documents in bytes. */
  maxTotalBytes?: number;
  /** Maximum number of chunks indexed in one call. */
  maxChunks?: number;
  /** Maximum number of chunks indexed by one ensureForQuery() call. */
  maxChunksPerQuery?: number;
  /** Time budget for one call, enforced before and between indexing batches. */
  timeoutMs?: number;
  /** How long to wait for another process's bootstrap before giving up. */
  lockTimeoutMs?: number;
  /**
   * Test seam: loads the embedder. Defaults to the real embedding pipeline.
   * Rejecting means embeddings are unavailable and the lexical fallback is used.
   */
  loadEmbedder?: (model: string) => Promise<unknown>;
}

export interface KnowledgeBootstrapResult {
  status: KnowledgeBootstrapStatus;
  mode?: KnowledgeBootstrapMode;
  /** Packaged documents indexed by this call (0 unless status is "bootstrapped"). */
  documentsIndexed: number;
  chunksIndexed: number;
  /** Short human-readable reason for "skipped", "failed", or a lexical bootstrap. */
  reason?: string;
  tookMs: number;
}

interface PackagedDocument {
  file: string;
  id: string;
  source: string;
  title: string;
  content: string;
}

interface BootstrapMarker {
  version: number;
  fingerprint: string;
  mode: KnowledgeBootstrapMode;
  documents: number;
  chunks: number;
  completedAt: string;
}

const MARKER_VERSION = 1;
const DEFAULT_MODEL = "nomic-embed-text-v1";
const DEFAULT_MAX_FILES = 200;
const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_CHUNKS = 500;
const DEFAULT_MAX_CHUNKS_PER_QUERY = 12;
const DEFAULT_TIMEOUT_MS = 60_000;

/** Deterministic document id for one packaged file. */
function documentId(relativePath: string): string {
  return `packaged:${relativePath.replace(/\.md$/, "")}`;
}

/**
 * Walk the packaged knowledge directory in sorted order, collecting markdown
 * files within the file-count and size limits. Symlinks are never followed.
 */
async function collectPackagedDocuments(
  root: string,
  limits: { maxFiles: number; maxFileBytes: number; maxTotalBytes: number }
): Promise<{ documents: PackagedDocument[]; skipped: number }> {
  const documents: PackagedDocument[] = [];
  let skipped = 0;
  let bytes = 0;

  const walk = async (directory: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (documents.length >= limits.maxFiles) {
        skipped += 1;
        continue;
      }
      const full = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith(".md")) continue;

      let info;
      try {
        info = await stat(full);
      } catch {
        skipped += 1;
        continue;
      }
      if (info.size > limits.maxFileBytes || bytes + info.size > limits.maxTotalBytes) {
        skipped += 1;
        continue;
      }

      let content: string;
      try {
        content = await readFile(full, "utf8");
      } catch {
        skipped += 1;
        continue;
      }
      if (content.trim().length === 0) {
        skipped += 1;
        continue;
      }
      bytes += info.size;

      const rel = relative(root, full).split(sep).join("/");
      documents.push({
        file: rel,
        id: documentId(rel),
        source: `nix-super-skill:packaged/${rel}`,
        title: rel.replace(/\.md$/, ""),
        content,
      });
    }
  };

  await walk(root);
  return { documents, skipped };
}

/** Content fingerprint: changing any packaged document changes the marker. */
function fingerprint(documents: PackagedDocument[]): string {
  const hash = createHash("sha256");
  for (const document of documents) {
    hash.update(document.id);
    hash.update("\0");
    hash.update(document.content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Chunk packaged markdown into knowledge items, deduplicated by content. */
function packagedItems(
  documents: PackagedDocument[],
  chunkSize: number,
  chunkOverlap: number,
  maxChunks: number
): KnowledgeItem[] {
  const seen = new Set<string>();
  const items: KnowledgeItem[] = [];
  for (const document of documents) {
    const chunks = chunkText(document.content, chunkSize, chunkOverlap);
    for (const [index, content] of chunks.entries()) {
      if (items.length >= maxChunks) return items;
      const hash = createHash("sha256").update(content).digest("hex");
      if (seen.has(hash)) continue;
      seen.add(hash);
      items.push({
        id: `${document.id}#chunk-${index}`,
        type: "pattern",
        title: chunks.length > 1 ? `${document.title} (part ${index + 1}/${chunks.length})` : document.title,
        content,
        source: document.source,
        score: 0,
        metadata: {
          sourceId: document.id,
          chunkIndex: index,
          sourceType: "packaged",
          sourceUrl: document.source,
          path: document.file,
          contentHash: hash,
        },
      });
    }
  }
  return items;
}

/**
 * Deterministic slice of items most relevant to a question: highest lexical
 * score first, ties broken by id. Only matching items are returned; when the
 * question matches nothing, the first items by id are used so a vague question
 * still makes progress instead of doing nothing.
 */
function relevantItems(items: KnowledgeItem[], question: string, limit: number): KnowledgeItem[] {
  const terms = lexicalTerms(question);
  const scored = items
    .map((item, order) => ({ item, order, score: lexicalScore(item, terms) }))
    .sort((left, right) => right.score - left.score || left.item.id.localeCompare(right.item.id) || left.order - right.order);
  const matches = scored.filter((entry) => entry.score > 0);
  return (matches.length > 0 ? matches : scored).slice(0, limit).map((entry) => entry.item);
}

async function readMarker(path: string): Promise<BootstrapMarker | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<BootstrapMarker>;
    if (parsed.version !== MARKER_VERSION || typeof parsed.fingerprint !== "string") return undefined;
    return {
      version: MARKER_VERSION,
      fingerprint: parsed.fingerprint,
      mode: parsed.mode === "lexical" ? "lexical" : "embedded",
      documents: typeof parsed.documents === "number" ? parsed.documents : 0,
      chunks: typeof parsed.chunks === "number" ? parsed.chunks : 0,
      completedAt: typeof parsed.completedAt === "string" ? parsed.completedAt : "",
    };
  } catch {
    return undefined;
  }
}

async function writeMarker(path: string, marker: BootstrapMarker): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(marker, null, 2), { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/**
 * Index the packaged knowledge documents on demand. Environmental failures (no
 * embedding model, no network, an unavailable store) are reported in the
 * result, never thrown: the server keeps starting either way.
 */
export class KnowledgeBootstrap {
  private config: Required<Omit<KnowledgeBootstrapConfig, "knowledgeDir" | "loadEmbedder">> & {
    knowledgeDir: string;
    loadEmbedder: (model: string) => Promise<unknown>;
  };
  private knowledgeGraph: KnowledgeGraph;

  constructor(knowledgeGraph: KnowledgeGraph, config: KnowledgeBootstrapConfig) {
    this.knowledgeGraph = knowledgeGraph;
    this.config = {
      dataDir: config.dataDir,
      knowledgeDir: config.knowledgeDir ?? DEFAULT_KNOWLEDGE_DIR,
      model: config.model ?? DEFAULT_MODEL,
      chunkSize: config.chunkSize ?? 512,
      chunkOverlap: config.chunkOverlap ?? 50,
      maxFiles: config.maxFiles ?? DEFAULT_MAX_FILES,
      maxFileBytes: config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
      maxTotalBytes: config.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
      maxChunks: config.maxChunks ?? DEFAULT_MAX_CHUNKS,
      maxChunksPerQuery: config.maxChunksPerQuery ?? DEFAULT_MAX_CHUNKS_PER_QUERY,
      timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      lockTimeoutMs: config.lockTimeoutMs ?? 30_000,
      loadEmbedder: config.loadEmbedder ?? ((model) => getEmbedder(model)),
    };
  }

  /** Path of the packaged document directory (for tests and diagnostics). */
  packagedDirectory(): string {
    return this.config.knowledgeDir;
  }

  /**
   * Bounded bootstrap for one knowledge question: index at most
   * maxChunksPerQuery matching packaged chunks that are not indexed yet.
   */
  async ensureForQuery(question: string): Promise<KnowledgeBootstrapResult> {
    return this.bootstrap((items) => relevantItems(items, question, this.config.maxChunksPerQuery));
  }

  /**
   * Full bootstrap of the packaged knowledge. Pass force to rebuild even when
   * everything is already indexed (for example after an upgrade).
   */
  async ensure(options: { force?: boolean } = {}): Promise<KnowledgeBootstrapResult> {
    return this.bootstrap((items) => items.slice(0, this.config.maxChunks), options);
  }

  private async bootstrap(
    select: (items: KnowledgeItem[]) => KnowledgeItem[],
    options: { force?: boolean } = {}
  ): Promise<KnowledgeBootstrapResult> {
    const startTime = Date.now();
    const markerPath = join(this.config.dataDir, BOOTSTRAP_MARKER_FILE);
    const collected = await collectPackagedDocuments(this.config.knowledgeDir, {
      maxFiles: this.config.maxFiles,
      maxFileBytes: this.config.maxFileBytes,
      maxTotalBytes: this.config.maxTotalBytes,
    });
    if (collected.documents.length === 0) {
      return {
        status: "skipped",
        documentsIndexed: 0,
        chunksIndexed: 0,
        reason: `no packaged knowledge documents found in ${this.packagedDirectory()}`,
        tookMs: Date.now() - startTime,
      };
    }

    const current = fingerprint(collected.documents);
    const allItems = packagedItems(
      collected.documents,
      this.config.chunkSize,
      this.config.chunkOverlap,
      this.config.maxChunks
    );
    const selected = select(allItems);
    if (selected.length === 0) {
      return {
        status: "skipped",
        documentsIndexed: 0,
        chunksIndexed: 0,
        reason: "packaged documents produced no knowledge items",
        tookMs: Date.now() - startTime,
      };
    }

    const marker = await readMarker(markerPath);
    const pending = options.force ? selected : await this.pendingItems(selected);
    if (pending.length === 0) {
      return {
        status: "already-bootstrapped",
        mode: marker?.mode,
        documentsIndexed: 0,
        chunksIndexed: 0,
        tookMs: Date.now() - startTime,
      };
    }

    try {
      return await withFileLock(
        join(this.config.dataDir, BOOTSTRAP_LOCK_FILE),
        async () => {
          // Another process may have indexed these while this one waited.
          const lockedMarker = await readMarker(markerPath);
          const lockedPending = options.force ? selected : await this.pendingItems(selected);
          if (lockedPending.length === 0) {
            return {
              status: "already-bootstrapped" as const,
              mode: lockedMarker?.mode,
              documentsIndexed: 0,
              chunksIndexed: 0,
              tookMs: Date.now() - startTime,
            };
          }

          if (Date.now() - startTime > this.config.timeoutMs) {
            return {
              status: "failed" as const,
              documentsIndexed: 0,
              chunksIndexed: 0,
              reason: `bootstrap exceeded its ${this.config.timeoutMs}ms budget before indexing`,
              tookMs: Date.now() - startTime,
            };
          }

          // Embeddings are optional: without them the same items are indexed
          // lexically so keyword queries still return real results.
          let mode: KnowledgeBootstrapMode = "embedded";
          let embeddingError: string | undefined;
          try {
            await this.config.loadEmbedder(this.config.model);
          } catch (error) {
            mode = "lexical";
            embeddingError = error instanceof Error ? error.message : String(error);
          }

          let indexed: number;
          if (mode === "embedded") {
            // The deadline is enforced between embedding batches, so a slow
            // model cannot run far past the configured budget.
            const outcome = await this.knowledgeGraph.indexItems(lockedPending, {
              deadline: startTime + this.config.timeoutMs,
            });
            indexed = outcome.indexed;
          } else {
            await this.knowledgeGraph.indexItemsWithoutEmbeddings(lockedPending);
            indexed = lockedPending.length;
          }

          // Record the current fingerprint only after a complete pass over the
          // selected items. After a partial pass, keep the old fingerprint so
          // the remaining chunks are still considered pending, but store the
          // mode so the next call re-embeds only items without an embedding
          // instead of all of them.
          const complete = indexed === lockedPending.length;
          const markerFingerprint = complete || lockedMarker === undefined ? current : lockedMarker.fingerprint;
          await writeMarker(markerPath, {
            version: MARKER_VERSION,
            fingerprint: markerFingerprint,
            mode,
            documents: collected.documents.length,
            chunks: allItems.length,
            completedAt: new Date().toISOString(),
          });
          logger.info(
            { mode, documents: collected.documents.length, chunks: indexed, selected: selected.length },
            "Packaged knowledge bootstrap completed"
          );
          return {
            status: "bootstrapped" as const,
            mode,
            documentsIndexed: new Set(lockedPending.slice(0, indexed).map((item) => item.metadata["sourceId"])).size,
            chunksIndexed: indexed,
            ...(embeddingError ? { reason: `embeddings unavailable, indexed lexically: ${embeddingError}` } : {}),
            ...(complete ? {} : { reason: `time budget reached after ${indexed} of ${lockedPending.length} chunks` }),
            tookMs: Date.now() - startTime,
          };
        },
        { timeoutMs: this.config.lockTimeoutMs }
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.warn({ error: reason }, "Packaged knowledge bootstrap failed; continuing without it");
      return {
        status: "failed",
        documentsIndexed: 0,
        chunksIndexed: 0,
        reason,
        tookMs: Date.now() - startTime,
      };
    }
  }

  /**
   * Selected items that still need indexing. An item is pending when it is not
   * stored, when its stored content hash differs (the packaged document
   * changed), or when it was stored lexically and the embedding model is now
   * loaded. The marker's fingerprint alone never forces a re-embed, so a
   * partial refresh cannot re-embed the same chunks on every query.
   */
  private async pendingItems(selected: KnowledgeItem[]): Promise<KnowledgeItem[]> {
    const stored = new Map(
      (await this.knowledgeGraph.storedItems(selected.map((item) => item.id))).map((item) => [item.id, item])
    );
    const canEmbed = isEmbedderLoaded(this.config.model);
    return selected.filter((item) => {
      const existing = stored.get(item.id);
      if (!existing) return true;
      if (existing.metadata["contentHash"] !== item.metadata["contentHash"]) return true;
      return canEmbed && !Array.isArray(existing.metadata["embedding"]);
    });
  }
}
