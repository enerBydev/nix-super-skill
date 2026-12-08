export type SourceType = "nixpkgs" | "github" | "docs" | "wiki";

export interface Provenance {
  sourceType: SourceType;
  sourceUrl: string;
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
