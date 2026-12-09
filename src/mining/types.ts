export type SourceType = "nixpkgs" | "github" | "docs" | "wiki";

export interface Provenance {
  sourceType: SourceType;
  sourceUrl: string;
  /**
   * Stable, revision-free identity of the source item (for example
   * `github:owner/repo/path` or `nixpkgs:channel/attributePath`).
   *
   * Document IDs are derived from this value, so a new commit or changed
   * content updates the same document instead of creating a new one.
   * `sourceUrl` and `revision` remain provenance/citation metadata.
   * Falls back to `sourceUrl` when absent.
   */
  sourceIdentity?: string;
  /** Repository-relative path for file-backed sources. */
  path?: string;
  revision: string;
  fetchedAt: string;
  license?: string;
}

export interface SourceChunk {
  id: string;
  documentId: string;
  ordinal: number;
  text: string;
  contentHash: string;
}

export interface SourceDocument {
  id: string;
  title: string;
  content: string;
  mimeType: string;
  provenance: Provenance;
  /** Source-provided metadata carried through ingestion (for example explicit package links). */
  metadata?: Record<string, unknown>;
  contentHash: string;
  chunks: SourceChunk[];
}

export interface SyncItemState {
  id: string;
  contentHash: string;
  revision: string;
  updatedAt: string;
  removedAt?: string;
}

export interface SourceSyncState {
  schemaVersion: 1;
  source: string;
  revision?: string;
  cursor?: string;
  etag?: string;
  lastSuccessAt?: string;
  items: Record<string, SyncItemState>;
}

export interface IncomingSyncItem {
  /** Stable item identity across revisions (never derived from the revision). */
  id: string;
  contentHash: string;
  revision: string;
}

export interface SyncDiff {
  added: string[];
  updated: string[];
  unchanged: string[];
  removed: string[];
}
