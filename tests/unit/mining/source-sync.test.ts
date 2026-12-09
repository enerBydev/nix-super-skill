import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applySourceSync, diffSourceSync, loadSourceSync, saveSourceSync } from "../../../src/mining/source-sync.js";
import { SourceSyncState } from "../../../src/mining/types.js";

let dir: string;
let statePath: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "source-sync-"));
  statePath = join(dir, "nested", "source-sync.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function previousState(): SourceSyncState {
  return {
    schemaVersion: 1,
    source: "github:example/repo",
    revision: "old",
    lastSuccessAt: "2026-01-01T00:00:00.000Z",
    items: {
      unchanged: { id: "unchanged", contentHash: "h1", revision: "r1", updatedAt: "2026-01-01T00:00:00.000Z" },
      updated: { id: "updated", contentHash: "h2", revision: "r2", updatedAt: "2026-01-01T00:00:00.000Z" },
      removed: { id: "removed", contentHash: "h3", revision: "r3", updatedAt: "2026-01-01T00:00:00.000Z" },
    },
  };
}

describe("source sync persistence", () => {
  it("returns null when no state exists", async () => {
    expect(await loadSourceSync(statePath)).toBeNull();
  });

  it("round-trips state through an atomic file write", async () => {
    const state = previousState();
    await saveSourceSync(statePath, state);
    expect(await loadSourceSync(statePath)).toEqual(state);
    const raw = await readFile(statePath, "utf8");
    expect(raw.endsWith("\n")).toBe(true);
  });

  it("rejects corrupt JSON instead of silently resetting history", async () => {
    await saveSourceSync(statePath, previousState());
    await writeFile(statePath, "not-json");
    await expect(loadSourceSync(statePath)).rejects.toThrow();
  });

  it("rejects an unsupported schema", async () => {
    await saveSourceSync(statePath, { ...previousState(), schemaVersion: 2 as 1 });
    await expect(loadSourceSync(statePath)).rejects.toThrow("Invalid source sync state");
  });
});

describe("source sync diff and apply", () => {
  it("classifies added, updated, unchanged, and removed items", () => {
    const diff = diffSourceSync(previousState(), [
      { id: "unchanged", contentHash: "h1", revision: "r1" },
      { id: "updated", contentHash: "changed", revision: "r2" },
      { id: "added", contentHash: "h4", revision: "r4" },
    ]);
    expect(diff).toEqual({
      added: ["added"],
      updated: ["updated"],
      unchanged: ["unchanged"],
      removed: ["removed"],
    });
  });

  it("treats a new revision with identical content as unchanged", () => {
    const diff = diffSourceSync(previousState(), [
      { id: "unchanged", contentHash: "h1", revision: "r1-new" },
    ]);
    expect(diff.unchanged).toEqual(["unchanged"]);
    expect(diff.updated).toEqual([]);
    expect(diff.added).toEqual([]);
  });

  it("treats the same identity with different content as updated", () => {
    const diff = diffSourceSync(previousState(), [
      { id: "unchanged", contentHash: "h1-changed", revision: "r1" },
    ]);
    expect(diff.updated).toEqual(["unchanged"]);
    expect(diff.unchanged).toEqual([]);
  });

  it("treats a reappearing removed item as added", () => {
    const state = previousState();
    state.items.removed = { ...state.items.removed!, removedAt: "2026-01-02T00:00:00.000Z" };
    expect(diffSourceSync(state, [{ id: "removed", contentHash: "h3", revision: "r3" }]).added).toEqual(["removed"]);
  });

  it("can merge incoming items without tombstoning when removals are not allowed", () => {
    const now = "2026-02-01T00:00:00.000Z";
    const next = applySourceSync(previousState(), [
      { id: "updated", contentHash: "h2-new", revision: "r2" },
    ], { source: "github:example/repo", allowRemovals: false, now });

    expect(next.items.updated?.contentHash).toBe("h2-new");
    expect(next.items.updated?.updatedAt).toBe(now);
    expect(next.items.unchanged?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(next.items.removed?.removedAt).toBeUndefined();
  });

  it("marks removals without deleting history and preserves unchanged timestamps", () => {
    const now = "2026-02-01T00:00:00.000Z";
    const next = applySourceSync(previousState(), [
      { id: "unchanged", contentHash: "h1", revision: "r1" },
      { id: "updated", contentHash: "h2-new", revision: "r2" },
    ], { source: "github:example/repo", revision: "new", cursor: "c1", etag: "e1", now });

    expect(next.revision).toBe("new");
    expect(next.cursor).toBe("c1");
    expect(next.etag).toBe("e1");
    expect(next.lastSuccessAt).toBe(now);
    expect(next.items.unchanged?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(next.items.updated?.contentHash).toBe("h2-new");
    expect(next.items.removed?.removedAt).toBe(now);
    expect(next.items.removed?.contentHash).toBe("h3");
  });

  it("keeps the item timestamp when only the revision changes", () => {
    const now = "2026-02-01T00:00:00.000Z";
    const next = applySourceSync(previousState(), [
      { id: "unchanged", contentHash: "h1", revision: "r1-new" },
    ], { source: "github:example/repo", revision: "new", now });
    expect(next.items.unchanged?.revision).toBe("r1-new");
    expect(next.items.unchanged?.updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });
});
