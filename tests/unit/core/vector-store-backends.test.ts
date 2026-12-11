import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  DEFAULT_MIN_SCORE,
  DEFAULT_VECTOR_BACKEND,
  VectorStore,
  VectorBackendKind,
} from "../../../src/core/vector-store.js";
import { withFileLock } from "../../../src/core/file-lock.js";
import { KnowledgeItem } from "../../../src/core/types.js";
import { existsSync } from "fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";

const DIMENSION = 768;

function queryEmbedding(): number[] {
  const query = new Array(DIMENSION).fill(0);
  query[0] = 1;
  return query;
}

// Unit vector whose cosine similarity with queryEmbedding() is `similarity`.
function embeddingAt(similarity: number): number[] {
  const embedding = new Array(DIMENSION).fill(0);
  embedding[0] = similarity;
  embedding[1] = Math.sqrt(1 - similarity * similarity);
  return embedding;
}

function itemWith(id: string, embedding: number[], type: KnowledgeItem["type"] = "package"): KnowledgeItem {
  return {
    id,
    type,
    title: id,
    content: id,
    source: "test",
    score: 0,
    metadata: { embedding },
  };
}

function jsonDocument(items: KnowledgeItem[], dimension = DIMENSION, version = 1): string {
  return JSON.stringify({ version, dimension, items });
}

for (const backend of ["json", "sqlite"] as VectorBackendKind[]) {
  describe(`VectorStore (${backend} backend)`, () => {
    let store: VectorStore;
    let tempDir: string;

    const open = (extra: { minScore?: number; dimension?: number } = {}): VectorStore =>
      new VectorStore({ dataDir: tempDir, dimension: extra.dimension ?? DIMENSION, backend, ...extra });

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), `nix-vs-${backend}-`));
      store = open();
    });

    afterEach(async () => {
      store.close();
      await rm(tempDir, { recursive: true, force: true });
    });

    it("should upsert and search items", async () => {
      await store.upsert([
        itemWith("item1", new Array(DIMENSION).fill(0.1)),
        itemWith("item2", new Array(DIMENSION).fill(0.2), "option"),
      ]);
      expect(await store.count()).toBe(2);

      const results = await store.search(new Array(DIMENSION).fill(0.1), { k: 5 });
      expect(results.length).toBeGreaterThan(0);
      expect(results[0]?.id).toBe("item1");
    });

    it("should filter by type", async () => {
      await store.upsert([
        itemWith("pkg1", new Array(DIMENSION).fill(0.5)),
        itemWith("opt1", new Array(DIMENSION).fill(0.1), "option"),
      ]);

      const packageResults = await store.search(new Array(DIMENSION).fill(0.5), {
        k: 5,
        filter: { type: "package" },
      });
      expect(packageResults.length).toBeGreaterThan(0);
      expect(packageResults.every((r) => r.type === "package")).toBe(true);
    });

    it("should reject invalid query embeddings and limits", async () => {
      await expect(store.search([1, 2])).rejects.toThrow(RangeError);
      await expect(store.search(new Array(DIMENSION).fill(Number.NaN))).rejects.toThrow(RangeError);
      await expect(store.search(new Array(DIMENSION).fill(0.1), { k: 0 })).rejects.toThrow(RangeError);
    });

    it("keeps the historical 0.1 cutoff as the default", async () => {
      await store.upsert([itemWith("strong", embeddingAt(0.5)), itemWith("weak", embeddingAt(0.05))]);

      const results = await store.search(queryEmbedding(), { k: 10 });

      expect(DEFAULT_MIN_SCORE).toBe(0.1);
      expect(results.map((result) => result.id)).toEqual(["strong"]);
    });

    it("returns the top k without a cutoff when minScore is -1", async () => {
      await store.upsert([
        itemWith("strong", embeddingAt(0.5)),
        itemWith("weak", embeddingAt(0.05)),
        itemWith("orthogonal", embeddingAt(0)),
      ]);
      const uncut = open({ minScore: -1 });
      try {
        const results = await uncut.search(queryEmbedding(), { k: 2 });
        expect(results.map((result) => result.id)).toEqual(["strong", "weak"]);
      } finally {
        uncut.close();
      }
    });

    it("rejects an invalid minScore", () => {
      for (const minScore of [Number.NaN, Number.POSITIVE_INFINITY, -1.5, 1.5]) {
        expect(() => open({ minScore })).toThrow(RangeError);
      }
    });

    it("should reject invalid item embeddings", async () => {
      await expect(store.upsert([itemWith("invalid", new Array(DIMENSION).fill(Number.NaN))])).rejects.toThrow(
        RangeError
      );
      await expect(store.upsert([itemWith("short", [1, 2, 3])])).rejects.toThrow(RangeError);
      expect(await store.count()).toBe(0);
    });

    it("should persist items across restarts", async () => {
      await store.upsert([itemWith("persistent", new Array(DIMENSION).fill(0.25))]);
      store.close();

      store = open();
      expect(await store.count()).toBe(1);
      const results = await store.search(new Array(DIMENSION).fill(0.25), { k: 1 });
      expect(results[0]?.id).toBe("persistent");
      expect(results[0]?.metadata["embedding"]).toHaveLength(DIMENSION);
    });

    it("should delete items and persist the deletion", async () => {
      await store.upsert([itemWith("keep", embeddingAt(0.5)), itemWith("temp-item", embeddingAt(0.4))]);
      expect(await store.count()).toBe(2);

      await store.delete(["temp-item"]);
      expect(await store.count()).toBe(1);

      store.close();
      store = open();
      expect(await store.count()).toBe(1);
      expect((await store.search(queryEmbedding(), { k: 5 })).map((result) => result.id)).toEqual(["keep"]);
    });

    it("should serialize concurrent mutations", async () => {
      await Promise.all([
        store.upsert([itemWith("one", embeddingAt(0.1))]),
        store.upsert([itemWith("two", embeddingAt(0.2))]),
      ]);
      expect(await store.count()).toBe(2);

      store.close();
      store = open();
      expect(await store.count()).toBe(2);
    });

    it("should serialize writes across two store instances", async () => {
      const second = open();
      await Promise.all([
        store.upsert([itemWith("one", embeddingAt(0.1))]),
        second.upsert([itemWith("two", embeddingAt(0.2))]),
        store.upsert([itemWith("three", embeddingAt(0.3))]),
        second.upsert([itemWith("four", embeddingAt(0.4))]),
      ]);
      second.close();

      const reopened = open();
      expect(await reopened.count()).toBe(4);
      reopened.close();
    });

    it("should reject dimension mismatches", async () => {
      await store.upsert([itemWith("one", embeddingAt(0.5))]);
      expect(() => open({ dimension: 3 })).toThrow();
      expect(() => open({ dimension: DIMENSION + 1 })).toThrow();
    });

    it("preserves metadata other than the embedding", async () => {
      const item = itemWith("meta", embeddingAt(0.5));
      item.metadata["tags"] = ["nix", "option"];
      item.metadata["nested"] = { a: 1, b: [true, null] };
      await store.upsert([item]);
      store.close();
      store = open();

      const [hit] = await store.search(queryEmbedding(), { k: 1 });
      expect(hit?.metadata["tags"]).toEqual(["nix", "option"]);
      expect(hit?.metadata["nested"]).toEqual({ a: 1, b: [true, null] });
      expect(hit?.metadata["embedding"]).toHaveLength(DIMENSION);
    });

    it("keeps items without an embedding and excludes them from a positive cutoff", async () => {
      const noEmbedding: KnowledgeItem = {
        id: "plain",
        type: "pattern",
        title: "plain",
        content: "no embedding",
        source: "test",
        score: 0,
        metadata: {},
      };
      await store.upsert([noEmbedding, itemWith("embedded", embeddingAt(0.5))]);
      expect(await store.count()).toBe(2);

      const positive = await store.search(queryEmbedding(), { k: 10 });
      expect(positive.map((result) => result.id)).toEqual(["embedded"]);

      const uncut = open({ minScore: -1 });
      try {
        const all = await uncut.search(queryEmbedding(), { k: 10 });
        expect(all.map((result) => result.id).sort()).toEqual(["embedded", "plain"]);
      } finally {
        uncut.close();
      }
    });
  });
}

describe("VectorStore backend parity", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-vs-parity-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("returns identical search results from the JSON and SQLite backends", async () => {
    const items = Array.from({ length: 40 }, (_, index) =>
      itemWith(
        `item-${index}`,
        embeddingAt((index - 20) / 20),
        (["option", "package", "module", "example", "pattern"] as const)[index % 5]
      )
    );
    const queries = [queryEmbedding(), embeddingAt(0.5), embeddingAt(-0.75)];

    const run = async (backend: VectorBackendKind) => {
      const dataDir = join(tempDir, backend);
      await mkdir(dataDir, { recursive: true });
      const store = new VectorStore({ dataDir, dimension: DIMENSION, backend, minScore: -1 });
      try {
        await store.upsert(items);
        const observed: KnowledgeItem[][] = [];
        for (const query of queries) {
          observed.push(await store.search(query, { k: 10 }));
          observed.push(await store.search(query, { k: 10, filter: { type: "option" } }));
        }
        return observed;
      } finally {
        store.close();
      }
    };

    expect(await run("sqlite")).toEqual(await run("json"));
  });

  it("migrates an existing JSON index into SQLite without data loss", async () => {
    const items = [
      itemWith("alpha", embeddingAt(0.5)),
      itemWith("beta", embeddingAt(-0.25), "option"),
      itemWith("gamma", embeddingAt(0)),
    ];
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument(items));

    const sqlite = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite", minScore: -1 });
    try {
      expect(await sqlite.count()).toBe(3);
      const results = await sqlite.search(queryEmbedding(), { k: 3 });
      expect(results.map((result) => result.id)).toEqual(["alpha", "gamma", "beta"]);
      expect(results[0]?.metadata["embedding"]).toHaveLength(DIMENSION);
    } finally {
      sqlite.close();
    }

    // The JSON file is retained for rollback under a distinct name.
    const migrated = JSON.parse(await readFile(join(tempDir, "vector-store.json.migrated"), "utf8"));
    expect(migrated.items.map((item: KnowledgeItem) => item.id)).toEqual(["alpha", "beta", "gamma"]);

    const reopened = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite", minScore: -1 });
    try {
      expect(await reopened.count()).toBe(3);
    } finally {
      reopened.close();
    }
  });

  it("round-trips a populated SQLite index back to JSON via the JSON backend reading the migrated file", async () => {
    const items = [itemWith("one", embeddingAt(0.4)), itemWith("two", embeddingAt(0.2))];
    const sqlite = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" });
    await sqlite.upsert(items);
    sqlite.close();

    // A JSON backend in the same directory starts empty: the SQLite file is a
    // different artifact, so the two backends never silently share state.
    const json = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "json" });
    try {
      expect(await json.count()).toBe(0);
      await json.upsert(items);
    } finally {
      json.close();
    }
    await writeFile(join(tempDir, "vector-store.json.migrated"), await readFile(join(tempDir, "vector-store.json")));
    await rm(join(tempDir, "vector-store.sqlite"), { force: true });

    const imported = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" });
    try {
      expect(await imported.count()).toBe(2);
    } finally {
      imported.close();
    }
  });

  it("rejects a corrupt JSON index when migrating", async () => {
    await writeFile(join(tempDir, "vector-store.json"), "not json");
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "Unable to migrate"
    );
  });

  it("rejects an incompatible JSON index version or dimension when migrating", async () => {
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([], DIMENSION, 99));
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "Incompatible vector store"
    );

    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([], DIMENSION + 1, 1));
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "Incompatible vector store"
    );
  });

  it("rejects a JSON index with a NaN embedding when migrating", async () => {
    await writeFile(
      join(tempDir, "vector-store.json"),
      jsonDocument([itemWith("bad", new Array(DIMENSION).fill(Number.NaN))])
    );
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "must contain exactly"
    );
  });

  it("rejects a corrupt SQLite index explicitly", async () => {
    await writeFile(join(tempDir, "vector-store.sqlite"), "definitely not a database");
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "Unable to load vector store"
    );
  });

  it("refuses to silently reinitialize a zero-byte SQLite index as empty", async () => {
    await writeFile(join(tempDir, "vector-store.sqlite"), "");
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "exists but is empty (0 bytes)"
    );
    // The file is left untouched for inspection or recovery.
    expect((await readFile(join(tempDir, "vector-store.sqlite"))).byteLength).toBe(0);
  });

  it("still imports the JSON index when the SQLite file is zero-byte and initialization is explicit", async () => {
    await writeFile(join(tempDir, "vector-store.sqlite"), "");
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("rescue", embeddingAt(0.5))]));

    const store = new VectorStore({
      dataDir: tempDir,
      dimension: DIMENSION,
      backend: "sqlite",
      allowEmptyDatabase: true,
    });
    try {
      expect(await store.count()).toBe(1);
    } finally {
      store.close();
    }
  });

  it("rejects a SQLite index stored with a different dimension", async () => {
    const first = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" });
    await first.upsert([itemWith("one", embeddingAt(0.5))]);
    first.close();

    expect(() => new VectorStore({ dataDir: tempDir, dimension: 8, backend: "sqlite" })).toThrow(
      "stored dimension 768, expected 8"
    );
  });

  it("rejects a SQLite schema from a newer release", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(tempDir, "vector-store.sqlite"));
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (99, datetime('now'))").run();
    db.close();

    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" })).toThrow(
      "schema version 99 is newer than supported"
    );
  });

  it("rejects an unknown backend", () => {
    expect(
      () => new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "nope" as VectorBackendKind })
    ).toThrow(RangeError);
  });

  it("keeps the JSON backend unchanged when it is selected explicitly", async () => {
    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "json" });
    await store.upsert([itemWith("legacy", embeddingAt(0.5))]);
    store.close();

    // The JSON backend writes only vector-store.json, never the SQLite file.
    await expect(readFile(join(tempDir, "vector-store.sqlite"))).rejects.toThrow();
    const document = JSON.parse(await readFile(join(tempDir, "vector-store.json"), "utf8"));
    expect(document.version).toBe(1);
    expect(document.dimension).toBe(DIMENSION);
    expect(document.items[0].id).toBe("legacy");
  });
});

describe("VectorStore default backend", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-vs-default-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("defaults to SQLite and writes vector-store.sqlite", async () => {
    expect(DEFAULT_VECTOR_BACKEND).toBe("sqlite");
    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      await store.upsert([itemWith("default", embeddingAt(0.5))]);
      expect(await store.count()).toBe(1);
    } finally {
      store.close();
    }
    expect(existsSync(join(tempDir, "vector-store.sqlite"))).toBe(true);
    expect(existsSync(join(tempDir, "vector-store.json"))).toBe(false);
  });

  it("imports an existing JSON index on the first default open and keeps it for rollback", async () => {
    const items = [itemWith("alpha", embeddingAt(0.5)), itemWith("beta", embeddingAt(0.2))];
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument(items));

    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await store.count()).toBe(2);
      expect((await store.search(queryEmbedding(), { k: 2 })).map((hit) => hit.id)).toEqual(["alpha", "beta"]);
    } finally {
      store.close();
    }
    expect(existsSync(join(tempDir, "vector-store.json.migrated"))).toBe(true);
  });

  it("falls back to an intact JSON index when SQLite cannot be initialized", async () => {
    const items = [itemWith("rescued", embeddingAt(0.5))];
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument(items));
    // A directory where the SQLite file must be makes SQLite fail to open it.
    await mkdir(join(tempDir, "vector-store.sqlite"));

    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await store.count()).toBe(1);
      await store.upsert([itemWith("written-after-fallback", embeddingAt(0.4))]);
      expect(await store.count()).toBe(2);
    } finally {
      store.close();
    }
    // The fallback used the JSON backend: the source file was updated in place
    // and never renamed, so no data is stranded in the unusable SQLite path.
    const document = JSON.parse(await readFile(join(tempDir, "vector-store.json"), "utf8"));
    expect(document.items.map((item: KnowledgeItem) => item.id).sort()).toEqual([
      "rescued",
      "written-after-fallback",
    ]);
    expect(existsSync(join(tempDir, "vector-store.json.migrated"))).toBe(false);
  });

  it("ignores a re-downloaded JSON index until the SQLite files are removed", async () => {
    // The documented re-download procedure: a populated SQLite index keeps
    // being authoritative, and only removing the SQLite files makes the next
    // open import the freshly downloaded JSON.
    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    await store.upsert([itemWith("original", embeddingAt(0.5))]);
    store.close();

    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("downloaded", embeddingAt(0.5))]));
    const ignored = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await ignored.count()).toBe(1);
      expect((await ignored.search(queryEmbedding(), { k: 1 }))[0]?.id).toBe("original");
    } finally {
      ignored.close();
    }

    for (const file of ["vector-store.sqlite", "vector-store.sqlite-wal", "vector-store.sqlite-shm"]) {
      await rm(join(tempDir, file), { force: true });
    }
    const imported = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await imported.count()).toBe(1);
      expect((await imported.search(queryEmbedding(), { k: 1 }))[0]?.id).toBe("downloaded");
    } finally {
      imported.close();
    }
  });

  // chmod 000 does not restrict root, so these cases need a non-root user.
  const itUnlessRoot = process.getuid?.() === 0 ? it.skip : it;

  itUnlessRoot("does not fall back at open when the SQLite path cannot be inspected (EACCES)", async () => {
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("json-item", embeddingAt(0.5))]));
    const blocked = join(tempDir, "blocked");
    await mkdir(blocked);
    await symlink(join(blocked, "vector-store.sqlite"), join(tempDir, "vector-store.sqlite"));
    await chmod(blocked, 0o000);
    try {
      // Only a confirmed ENOENT means absent: EACCES may hide a populated
      // database, so the open must fail instead of serving the JSON index.
      expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION })).toThrow("Unable to load vector store");
    } finally {
      await chmod(blocked, 0o755);
    }
  });

  itUnlessRoot("refuses a fallback write when the SQLite path cannot be inspected (EACCES)", async () => {
    // A opens in fallback mode because vector-store.sqlite is a directory.
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("seed", embeddingAt(0.5))]));
    await mkdir(join(tempDir, "vector-store.sqlite"));
    const a = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await a.count()).toBe(1);

      // The path becomes an inaccessible symlink: stat fails with EACCES, not
      // ENOENT, so it may hide a populated database.
      await rm(join(tempDir, "vector-store.sqlite"), { recursive: true, force: true });
      const blocked = join(tempDir, "blocked");
      await mkdir(blocked);
      await symlink(join(blocked, "vector-store.sqlite"), join(tempDir, "vector-store.sqlite"));
      await chmod(blocked, 0o000);
      try {
        await expect(a.upsert([itemWith("hidden", embeddingAt(0.4))])).rejects.toThrow(
          "may hold a SQLite store"
        );
      } finally {
        await chmod(blocked, 0o755);
      }
    } finally {
      a.close();
    }

    // The refused write is not in the JSON source.
    const json = JSON.parse(await readFile(join(tempDir, "vector-store.json"), "utf8"));
    expect(json.items.map((item: KnowledgeItem) => item.id)).toEqual(["seed"]);
  });

  it("never acknowledges a fallback write that a later SQLite open would hide", async () => {
    // A opens first: vector-store.sqlite is a directory, so SQLite is unusable
    // and A falls back to JSON.
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("seed", embeddingAt(0.5))]));
    await mkdir(join(tempDir, "vector-store.sqlite"));
    const a = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await a.count()).toBe(1);

      // B removes the obstacle and opens the default backend, which migrates
      // the JSON index into SQLite.
      await rm(join(tempDir, "vector-store.sqlite"), { recursive: true, force: true });
      const b = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
      try {
        expect(await b.count()).toBe(1);
      } finally {
        b.close();
      }

      // A's write is now refused instead of being acknowledged into a JSON
      // file that every default open ignores.
      await expect(a.upsert([itemWith("late", embeddingAt(0.4))])).rejects.toThrow(
        "Refusing to write to the JSON fallback"
      );
    } finally {
      a.close();
    }

    // Whatever was acknowledged is visible through the default backend: the
    // refused write never landed anywhere.
    const reopened = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await reopened.count()).toBe(1);
    } finally {
      reopened.close();
    }
    // B's verified import retired the JSON source; the refused write is absent
    // from it.
    const migrated = JSON.parse(await readFile(join(tempDir, "vector-store.json.migrated"), "utf8"));
    expect(migrated.items.map((item: KnowledgeItem) => item.id)).toEqual(["seed"]);
  });

  it("never falls back when the SQLite database may hold items", async () => {
    // A populated SQLite store plus a stale JSON file: preferring JSON would
    // silently hide everything written to SQLite.
    const first = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite" });
    await first.upsert([itemWith("only-in-sqlite", embeddingAt(0.5))]);
    first.close();
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("stale-json", embeddingAt(0.5))]));
    // Corrupt the database so the open fails after it has items.
    await writeFile(join(tempDir, "vector-store.sqlite"), "definitely not a database");

    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION })).toThrow("Unable to load vector store");
  });

  it("does not fall back while another process may be migrating", async () => {
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("waiting", embeddingAt(0.5))]));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const lock = withFileLock(join(tempDir, "vector-store.migration.lock"), () => held, { timeoutMs: 5000 });

    // The SQLite open times out on the migration lock; the JSON index must not
    // be opened for writing while the (simulated) migration owns the lock.
    expect(() =>
      new VectorStore({ dataDir: tempDir, dimension: DIMENSION, lockTimeoutMs: 100 })
    ).toThrow("Timed out waiting for lock");
    release();
    await lock;

    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION });
    try {
      expect(await store.count()).toBe(1);
    } finally {
      store.close();
    }
  });

  it("refuses the fallback when the SQLite schema is newer, even with an empty items table", async () => {
    // A future schema may keep data in tables this version does not know, so
    // an empty items table is not proof that nothing would be hidden.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(tempDir, "vector-store.sqlite"));
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.exec("CREATE TABLE items (id TEXT PRIMARY KEY, document TEXT NOT NULL, embedding BLOB, updated_at TEXT NOT NULL)");
    // A future schema that keeps its data elsewhere: items is empty.
    db.exec("CREATE TABLE future_index (id TEXT PRIMARY KEY)");
    db.prepare("INSERT INTO future_index (id) VALUES ('hidden')").run();
    db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (99, datetime('now'))").run();
    db.close();
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("old", embeddingAt(0.5))]));

    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION })).toThrow("schema version 99");
  });

  it("refuses the fallback when the stored SQLite dimension differs from the JSON store", async () => {
    // The SQLite meta table records a different embedding model's dimension;
    // silently loading the JSON index would serve wrong vectors.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(join(tempDir, "vector-store.sqlite"));
    db.exec("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO meta (key, value) VALUES ('dimension', '384')").run();
    db.close();
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("json-item", embeddingAt(0.5))]));

    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION })).toThrow("dimension 384, expected 768");
  });

  it("keeps a zero-byte SQLite file strict even when a JSON index could be used", async () => {
    // A zero-byte database may still hold data in a sibling -wal, so it is
    // never silently bypassed in favor of JSON.
    await writeFile(join(tempDir, "vector-store.sqlite"), "");
    await writeFile(join(tempDir, "vector-store.json"), jsonDocument([itemWith("ignored", embeddingAt(0.5))]));
    expect(() => new VectorStore({ dataDir: tempDir, dimension: DIMENSION })).toThrow("exists but is empty (0 bytes)");
  });
});
