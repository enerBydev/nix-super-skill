import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { IncomingSyncItem, SourceSyncState, SyncDiff } from "./types.js";

export async function loadSourceSync(path: string): Promise<SourceSyncState | null> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }

  const parsed = JSON.parse(raw) as SourceSyncState;
  if (parsed.schemaVersion !== 1 || typeof parsed.source !== "string" || typeof parsed.items !== "object" || parsed.items === null) {
    throw new Error(`Invalid source sync state: ${path}`);
  }
  return parsed;
}

export async function saveSourceSync(path: string, state: SourceSyncState): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

/**
 * State is keyed by the stable source identity (`IncomingSyncItem.id`), never by
 * the revision. `contentHash` alone decides unchanged vs updated; `revision` is
 * provenance metadata that is refreshed in place.
 */
export function diffSourceSync(previous: SourceSyncState | null, incoming: IncomingSyncItem[]): SyncDiff {
  const diff: SyncDiff = { added: [], updated: [], unchanged: [], removed: [] };
  const incomingById = new Map(incoming.map((item) => [item.id, item]));

  for (const item of incomingById.values()) {
    const existing = previous?.items[item.id];
    if (!existing || existing.removedAt) diff.added.push(item.id);
    else if (existing.contentHash !== item.contentHash) diff.updated.push(item.id);
    else diff.unchanged.push(item.id);
  }

  for (const [id, existing] of Object.entries(previous?.items ?? {})) {
    if (!incomingById.has(id) && !existing.removedAt) diff.removed.push(id);
  }

  for (const key of ["added", "updated", "unchanged", "removed"] as const) diff[key].sort();
  return diff;
}

export function applySourceSync(
  previous: SourceSyncState | null,
  incoming: IncomingSyncItem[],
  metadata: {
    source: string;
    revision?: string;
    cursor?: string;
    etag?: string;
    now?: string;
    /** Tombstone previous items missing from incoming. Set false when enumeration was incomplete. */
    allowRemovals?: boolean;
  }
): SourceSyncState {
  const now = metadata.now ?? new Date().toISOString();
  const items: SourceSyncState["items"] = { ...(previous?.items ?? {}) };
  const incomingById = new Map(incoming.map((item) => [item.id, item]));

  for (const item of incomingById.values()) {
    const existing = items[item.id];
    items[item.id] = {
      id: item.id,
      contentHash: item.contentHash,
      revision: item.revision,
      updatedAt: existing && !existing.removedAt && existing.contentHash === item.contentHash
        ? existing.updatedAt
        : now,
    };
  }
  if (metadata.allowRemovals ?? true) {
    for (const [id, existing] of Object.entries(items)) {
      if (!incomingById.has(id) && !existing.removedAt) items[id] = { ...existing, removedAt: now };
    }
  }

  return {
    schemaVersion: 1,
    source: metadata.source,
    revision: metadata.revision,
    cursor: metadata.cursor,
    etag: metadata.etag,
    lastSuccessAt: now,
    items,
  };
}
