// Vector store with pluggable JSON/SQLite persistence and in-memory cosine search
//
// SQLite is the default backend: each item is a row, so writes are incremental
// and concurrent writers rely on WAL plus busy_timeout instead of a file lock.
// The JSON backend remains as an explicit opt-out for deployments that need the
// single human-readable vector-store.json file: it rewrites the whole index
// atomically under a cross-process file lock on every mutation. Both backends
// keep the same public VectorStore interface and search results.

import { existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { KnowledgeItem } from "./types.js";
import { getLogger } from "./logger.js";
import { withFileLock, withFileLockSync, FileLockOptions } from "./file-lock.js";
import { enableWal } from "./sqlite.js";
import { withSpan } from "./tracing.js";
import { lexicalScore, lexicalTerms } from "./lexical.js";

const logger = getLogger();
const STORAGE_VERSION = 1;
const SQLITE_SCHEMA_VERSION = 1;
const JSON_FILE = "vector-store.json";
const SQLITE_FILE = "vector-store.sqlite";
const MIGRATED_JSON_FILE = `${JSON_FILE}.migrated`;
// Dedicated lock for the JSON -> SQLite import. It is separate from the JSON
// backend's vector-store.lock so a process that opens both backends on the same
// directory can never deadlock on itself.
const MIGRATION_LOCK_FILE = "vector-store.migration.lock";

/**
 * Historical similarity cutoff, kept as the default so existing callers keep
 * their current behavior. Lower it (down to -1) to surface weaker matches.
 */
export const DEFAULT_MIN_SCORE = 0.1;

/** Persistence backend for the vector index. */
export type VectorBackendKind = "json" | "sqlite";

/**
 * Default persistence backend. SQLite is chosen because the full-file rewrite
 * of the JSON backend makes every mutation O(index size): at 10k items a single
 * upsert takes seconds and at 50k it takes tens of seconds, while SQLite stays
 * in the millisecond range and uses less peak memory. JSON remains a supported
 * opt-out. See docs/public/vector-store-scale.md for the measurements.
 */
export const DEFAULT_VECTOR_BACKEND: VectorBackendKind = "sqlite";

export interface VectorStoreConfig {
  dataDir: string;
  dimension: number; // nomic-embed-text-v1 = 768
  /**
   * Cosine similarity cutoff applied by search, in the inclusive range -1..1.
   * Hits must score strictly greater than this value. Defaults to
   * DEFAULT_MIN_SCORE (0.1); use -1 to always return the top k.
   */
  minScore?: number;
  /**
   * Persistence backend. Defaults to DEFAULT_VECTOR_BACKEND ("sqlite"), which
   * uses vector-store.sqlite and imports an existing JSON index on first open.
   * Set "json" to keep reading and writing vector-store.json directly.
   */
  backend?: VectorBackendKind;
  /** SQLite busy timeout in milliseconds. Defaults to 5000. */
  busyTimeoutMs?: number;
  /**
   * Allow opening a zero-byte vector-store.sqlite as a brand-new store. A
   * zero-byte file is normally the residue of a crash or a failed copy, and
   * SQLite would silently initialize it empty, so it is rejected by default.
   * Only set this after verifying that the file really contains no data.
   */
  allowEmptyDatabase?: boolean;
  lockTimeoutMs?: number;
  lockStaleMs?: number;
  lockRetryMs?: number;
}

interface StoredVectorIndex {
  version: number;
  dimension: number;
  items: KnowledgeItem[];
}

/**
 * Backend contract. `items` is the current in-memory view used for search; the
 * backend owns it and keeps it consistent with persisted state.
 */
interface PersistenceBackend {
  readonly kind: VectorBackendKind;
  readonly items: Map<string, KnowledgeItem>;
  mutate(change: (items: Map<string, KnowledgeItem>) => void): Promise<void>;
  remove(ids: string[]): Promise<void>;
  /** Refresh the in-memory view if another process committed changes. */
  sync(): void;
  close(): void;
}

function assertEmbedding(value: unknown, dimension: number, name: string): asserts value is number[] {
  if (
    !Array.isArray(value) ||
    value.length !== dimension ||
    value.some((entry) => typeof entry !== "number" || !Number.isFinite(entry))
  ) {
    throw new RangeError(`${name} must contain exactly ${dimension} finite numbers`);
  }
}

function encodeEmbedding(embedding: readonly number[]): Uint8Array {
  const values = Float64Array.from(embedding);
  return new Uint8Array(values.buffer, 0, values.byteLength);
}

function decodeEmbedding(blob: Uint8Array): number[] {
  if (blob.byteLength % 8 !== 0) throw new Error(`embedding blob has ${blob.byteLength} bytes, expected a multiple of 8`);
  const values = new Float64Array(blob.byteLength / 8);
  new Uint8Array(values.buffer).set(blob);
  return Array.from(values);
}

function loadJsonIndex(filePath: string, dimension: number): Map<string, KnowledgeItem> {
  let parsed: StoredVectorIndex;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as StoredVectorIndex;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
    throw new Error(`Unable to load vector store ${filePath}: ${(error as Error).message}`);
  }

  if (parsed.version !== STORAGE_VERSION || parsed.dimension !== dimension || !Array.isArray(parsed.items)) {
    throw new Error(
      `Incompatible vector store ${filePath}: expected version ${STORAGE_VERSION} and dimension ${dimension}`
    );
  }
  const items = new Map<string, KnowledgeItem>();
  for (const item of parsed.items) {
    if (!item.id) throw new Error(`Invalid knowledge item in ${filePath}: missing id`);
    const embedding = item.metadata?.["embedding"];
    if (embedding !== undefined) assertEmbedding(embedding, dimension, `embedding for ${item.id}`);
    items.set(item.id, item);
  }
  return items;
}

class JsonFileBackend implements PersistenceBackend {
  readonly kind = "json" as const;
  items: Map<string, KnowledgeItem> = new Map();
  private dimension: number;
  private dataDir: string;
  private filePath: string;
  private lockPath: string;
  private lockOptions: FileLockOptions;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string, dimension: number, lockOptions: FileLockOptions) {
    this.dimension = dimension;
    this.dataDir = dataDir;
    this.filePath = join(dataDir, JSON_FILE);
    this.lockPath = join(dataDir, "vector-store.lock");
    this.lockOptions = lockOptions;
    this.reload();
  }

  sync(): void {
    // The JSON backend reloads inside the lock on every mutation; reads use
    // the last loaded snapshot, matching historical behavior.
  }

  private reload(): void {
    this.items = loadJsonIndex(this.filePath, this.dimension);
  }

  mutate(change: (items: Map<string, KnowledgeItem>) => void): Promise<void> {
    const operation = this.mutationQueue.then(async () => {
      await withFileLock(
        this.lockPath,
        async () => {
          // Reload inside the lock so a concurrent process's committed items are not overwritten.
          this.reload();
          const next = new Map(this.items);
          change(next);
          await this.persist(next);
          this.items = next;
        },
        this.lockOptions
      );
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  remove(ids: string[]): Promise<void> {
    return this.mutate((next) => {
      for (const id of ids) next.delete(id);
    });
  }

  private async persist(items: Map<string, KnowledgeItem>): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    const document: StoredVectorIndex = {
      version: STORAGE_VERSION,
      dimension: this.dimension,
      items: Array.from(items.values()),
    };
    try {
      await writeFile(tempPath, JSON.stringify(document), { flag: "wx" });
      await rename(tempPath, this.filePath);
    } finally {
      await rm(tempPath, { force: true });
    }
  }

  close(): void {
    this.items.clear();
  }
}

class SqliteVectorBackend implements PersistenceBackend {
  readonly kind = "sqlite" as const;
  items: Map<string, KnowledgeItem> = new Map();
  private db: DatabaseSync | null = null;
  private dimension: number;
  private dbPath: string;
  private jsonPath: string;
  private lockPath: string;
  private lockOptions: FileLockOptions;
  private dataVersion = 0;
  private mutationQueue: Promise<void> = Promise.resolve();
  private upsertStatement!: StatementSync;
  private deleteStatement!: StatementSync;

  constructor(
    dataDir: string,
    dimension: number,
    busyTimeoutMs: number,
    options: { allowEmptyDatabase?: boolean; lock?: FileLockOptions } = {}
  ) {
    this.dimension = dimension;
    this.dbPath = join(dataDir, SQLITE_FILE);
    this.jsonPath = join(dataDir, JSON_FILE);
    this.lockPath = join(dataDir, MIGRATION_LOCK_FILE);
    this.lockOptions = options.lock ?? {};
    mkdirSync(dataDir, { recursive: true });
    try {
      // Serialize database initialization across processes. Besides making the
      // JSON import single-writer, this also keeps concurrent first opens from
      // observing each other's transiently zero-byte database (SQLite creates
      // the file empty, then writes the header) and misreading it as corrupt.
      withFileLockSync(
        this.lockPath,
        () => {
          this.rejectEmptyDatabase(options.allowEmptyDatabase ?? false);
          this.initializeDatabase(busyTimeoutMs);
        },
        this.lockOptions
      );
    } catch (error) {
      this.close();
      const message = (error as Error).message;
      if (
        message.startsWith("Incompatible vector store") ||
        message.startsWith("Unable to load vector store") ||
        message.startsWith("Unable to migrate") ||
        message.startsWith("Refusing to initialize")
      ) {
        throw error;
      }
      throw new Error(`Unable to load vector store ${this.dbPath}: ${message}`, { cause: error });
    }
  }

  private initializeDatabase(busyTimeoutMs: number): void {
    this.db = new DatabaseSync(this.dbPath);
    // Set busy_timeout first: switching to WAL needs a lock and may wait on
    // another process opening the same fresh database.
    this.db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`);
    enableWal(this.db, Math.max(0, busyTimeoutMs));
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.migrateSchema();
    this.checkDimension();
    this.reload();
    this.importJsonIndex();
    this.dataVersion = this.readDataVersion();
    this.upsertStatement = this.requireDb().prepare(`
      INSERT INTO items (id, document, embedding, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        document = excluded.document,
        embedding = excluded.embedding,
        updated_at = excluded.updated_at
    `);
    this.deleteStatement = this.requireDb().prepare("DELETE FROM items WHERE id = ?");
  }

  private requireDb(): DatabaseSync {
    if (!this.db) throw new Error("Vector store is closed");
    return this.db;
  }

  /**
   * SQLite treats a zero-byte database file as a brand-new database and
   * initializes it empty, silently discarding whatever the user believes is
   * stored there. A zero-byte file is almost always a crash or copy residue, and
   * when a -wal file survives next to it the committed data lives only in that
   * WAL, so refuse it unless the caller explicitly opted into a fresh
   * initialization.
   */
  private rejectEmptyDatabase(allowEmptyDatabase: boolean): void {
    let size: number;
    try {
      size = statSync(this.dbPath).size;
    } catch {
      return; // No database yet: a fresh store is legitimate.
    }
    if (size === 0 && !allowEmptyDatabase) {
      const wal = `${this.dbPath}-wal`;
      const walHint = existsSync(wal)
        ? ` A ${wal} file exists next to it and may hold the real data: back up both files before deleting anything.`
        : "";
      throw new Error(
        `Refusing to initialize ${this.dbPath}: the file exists but is empty (0 bytes).${walHint} ` +
          `Delete it to start a fresh store, or set allowEmptyDatabase to confirm.`
      );
    }
  }

  private migrateSchema(): void {
    const db = this.requireDb();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_version (
          version INTEGER PRIMARY KEY,
          applied_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          document TEXT NOT NULL,
          embedding BLOB,
          updated_at TEXT NOT NULL
        );
      `);
      const row = db.prepare("SELECT MAX(version) AS version FROM schema_version").get() as { version?: number | null };
      const version = row?.version ?? 0;
      if (version > SQLITE_SCHEMA_VERSION) {
        throw new Error(
          `Incompatible vector store ${this.dbPath}: schema version ${version} is newer than supported ${SQLITE_SCHEMA_VERSION}`
        );
      }
      if (version < SQLITE_SCHEMA_VERSION) {
        db.prepare("INSERT OR REPLACE INTO schema_version (version, applied_at) VALUES (?, datetime('now'))").run(
          SQLITE_SCHEMA_VERSION
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failures; the original error is more useful.
      }
      throw error;
    }
  }

  private checkDimension(): void {
    const db = this.requireDb();
    // Two processes can open a fresh store at the same time, so insert
    // optimistically and then validate whatever value won the race.
    db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('dimension', ?)").run(String(this.dimension));
    const row = db.prepare("SELECT value FROM meta WHERE key = 'dimension'").get() as { value?: string } | undefined;
    const stored = Number(row?.value);
    if (!Number.isInteger(stored) || stored !== this.dimension) {
      throw new Error(
        `Incompatible vector store ${this.dbPath}: stored dimension ${String(row?.value)}, expected ${this.dimension}`
      );
    }
  }

  private readDataVersion(): number {
    const row = this.requireDb().prepare("PRAGMA data_version").get() as { data_version?: number } | undefined;
    return row?.data_version ?? 0;
  }

  private reload(): void {
    const rows = this.requireDb()
      .prepare("SELECT id, document, embedding FROM items ORDER BY rowid")
      .all() as Array<{ id: string; document: string; embedding: Uint8Array | null }>;
    const items = new Map<string, KnowledgeItem>();
    for (const row of rows) {
      items.set(row.id, this.decodeRow(row.id, row.document, row.embedding));
    }
    this.items = items;
  }

  private decodeRow(id: string, document: string, embeddingBlob: Uint8Array | null): KnowledgeItem {
    let parsed: unknown;
    try {
      parsed = JSON.parse(document);
    } catch (error) {
      throw new Error(`Invalid knowledge item in ${this.dbPath}: ${id} has malformed metadata (${(error as Error).message})`);
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid knowledge item in ${this.dbPath}: ${id} is not an object`);
    }
    const item = parsed as KnowledgeItem;
    if (item.id !== id) {
      throw new Error(`Invalid knowledge item in ${this.dbPath}: row id ${id} does not match document id ${String(item.id)}`);
    }
    if (typeof item.metadata !== "object" || item.metadata === null || Array.isArray(item.metadata)) {
      throw new Error(`Invalid knowledge item in ${this.dbPath}: ${id} has no metadata object`);
    }
    const metadata = { ...item.metadata };
    const inlineEmbedding = metadata["embedding"];
    if (inlineEmbedding !== undefined) assertEmbedding(inlineEmbedding, this.dimension, `embedding for ${id}`);
    if (embeddingBlob) {
      const embedding = decodeEmbedding(embeddingBlob);
      assertEmbedding(embedding, this.dimension, `embedding for ${id}`);
      metadata["embedding"] = embedding;
    } else {
      delete metadata["embedding"];
    }
    return { ...item, metadata };
  }

  /**
   * Import a legacy JSON index into SQLite exactly once.
   *
   * Concurrent first opens used to race here: every opener saw an empty table
   * and inserted the same rows, so losers failed with UNIQUE constraint errors
   * or committed a partial index. The import is therefore single-writer (the
   * constructor holds a dedicated cross-process file lock), transactional
   * (BEGIN IMMEDIATE, so the emptiness check and the inserts are one atomic
   * step), and verified (row count and per-item content hash must match the
   * JSON source) before the JSON file is renamed to .migrated. Waiters that
   * lose the lock re-check the table and find it already populated.
   */
  private importJsonIndex(): void {
    if (!existsSync(this.jsonPath)) return;
    if (this.items.size > 0) {
      this.warnIgnoredJsonIndex();
      return;
    }
    this.migrateJsonIndexLocked();
    this.reload();
  }

  private warnIgnoredJsonIndex(): void {
    if (this.items.size > 0 && existsSync(this.jsonPath)) {
      logger.warn(
        { json: this.jsonPath, sqlite: this.dbPath },
        "SQLite vector store already has items; ignoring the JSON index"
      );
    }
  }

  /** Runs while holding the migration lock. */
  private migrateJsonIndexLocked(): void {
    let imported: Map<string, KnowledgeItem>;
    try {
      imported = loadJsonIndex(this.jsonPath, this.dimension);
    } catch (error) {
      throw new Error(`Unable to migrate ${this.jsonPath} to ${this.dbPath}: ${(error as Error).message}`);
    }

    const db = this.requireDb();
    const expected = new Map<string, string>();
    for (const item of imported.values()) expected.set(item.id, fingerprintItem(item));

    // BEGIN IMMEDIATE takes the write lock up front, so the emptiness check
    // below and the inserts are one atomic step even against other processes.
    db.exec("BEGIN IMMEDIATE");
    try {
      const existingCount = db.prepare("SELECT COUNT(*) AS count FROM items").get() as { count?: number };
      if ((existingCount.count ?? 0) > 0) {
        // Someone populated the store after our initial read (for example a
        // process that crashed right after committing but before renaming).
        // The transaction imported nothing, so the JSON file stays in place.
        db.exec("ROLLBACK");
        logger.warn(
          { json: this.jsonPath, sqlite: this.dbPath, items: existingCount.count },
          "SQLite vector store already has items; ignoring the JSON index"
        );
        return;
      }

      const insert = db.prepare("INSERT INTO items (id, document, embedding, updated_at) VALUES (?, ?, ?, ?)");
      const now = new Date().toISOString();
      for (const item of imported.values()) {
        const { document, embedding } = serializeItem(item);
        insert.run(item.id, document, embedding, now);
      }

      const rows = db.prepare("SELECT id, document, embedding FROM items").all() as Array<{
        id: string;
        document: string;
        embedding: Uint8Array | null;
      }>;
      const actual = new Map<string, string>();
      for (const row of rows) actual.set(row.id, fingerprintRow(row.id, row.document, row.embedding));
      const mismatch = verifyImport(expected, actual);
      if (mismatch) {
        throw new Error(`import verification failed: ${mismatch}`);
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback failures; the original error is more useful.
      }
      throw new Error(`Unable to migrate ${this.jsonPath} to ${this.dbPath}: ${(error as Error).message}`);
    }

    // The data is committed and verified; only now retire the JSON source. If
    // this fails the next open sees a populated table and keeps the JSON file
    // untouched with a warning, so nothing is ever lost.
    try {
      renameSync(this.jsonPath, join(dirname(this.dbPath), MIGRATED_JSON_FILE));
    } catch (error) {
      logger.warn({ error, json: this.jsonPath }, "Imported the JSON vector index but could not rename it");
    }
    this.reload();
    logger.info(
      { json: this.jsonPath, sqlite: this.dbPath, items: imported.size },
      "Migrated the JSON vector index to SQLite"
    );
  }

  sync(): void {
    if (!this.db) return;
    // data_version changes only when another connection commits, so this is a
    // cheap way to pick up cross-process writes without reloading on every read.
    const current = this.readDataVersion();
    if (current !== this.dataVersion) {
      this.reload();
      this.dataVersion = current;
    }
  }

  mutate(change: (items: Map<string, KnowledgeItem>) => void): Promise<void> {
    const operation = this.mutationQueue.then(() => {
      const db = this.requireDb();
      db.exec("BEGIN IMMEDIATE");
      try {
        // Only reload when another connection committed since our snapshot:
        // that keeps the read-modify-write atomic without an O(n) reload on
        // every write in the common single-writer case.
        const current = this.readDataVersion();
        if (current !== this.dataVersion) {
          this.reload();
          this.dataVersion = current;
        }
        const next = new Map(this.items);
        change(next);
        const now = new Date().toISOString();
        for (const [id, item] of next) {
          if (this.items.get(id) === item) continue;
          const { document, embedding } = serializeItem(item);
          this.upsertStatement.run(id, document, embedding, now);
        }
        for (const id of this.items.keys()) {
          if (!next.has(id)) this.deleteStatement.run(id);
        }
        db.exec("COMMIT");
        this.items = next;
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failures; the original error is more useful.
        }
        throw error;
      }
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  remove(ids: string[]): Promise<void> {
    const operation = this.mutationQueue.then(() => {
      const db = this.requireDb();
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const id of ids) this.deleteStatement.run(id);
        db.exec("COMMIT");
        for (const id of ids) this.items.delete(id);
      } catch (error) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // Ignore rollback failures; the original error is more useful.
        }
        throw error;
      }
    });
    this.mutationQueue = operation.catch(() => undefined);
    return operation;
  }

  close(): void {
    this.items.clear();
    try {
      this.db?.close();
    } catch {
      // Closing an already-closed handle is harmless.
    }
    this.db = null;
  }
}

function serializeItem(item: KnowledgeItem): { document: string; embedding: Uint8Array | null } {
  const metadata = { ...item.metadata };
  const embedding = metadata["embedding"];
  delete metadata["embedding"];
  return {
    document: JSON.stringify({ ...item, metadata }),
    embedding: Array.isArray(embedding) ? encodeEmbedding(embedding) : null,
  };
}

/**
 * Stable content hash used to verify a JSON -> SQLite import. It covers the
 * exact document and embedding bytes that round-trip through the database.
 */
function fingerprintRow(id: string, document: string, embedding: Uint8Array | null): string {
  const hash = createHash("sha256");
  hash.update(id);
  hash.update("\0");
  hash.update(document);
  hash.update("\0");
  if (embedding) hash.update(Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength));
  return hash.digest("hex");
}

function fingerprintItem(item: KnowledgeItem): string {
  const { document, embedding } = serializeItem(item);
  return fingerprintRow(item.id, document, embedding);
}

/** Returns a human-readable mismatch description, or null when both sides agree. */
function verifyImport(expected: Map<string, string>, actual: Map<string, string>): string | null {
  if (expected.size !== actual.size) {
    return `expected ${expected.size} items but the database has ${actual.size}`;
  }
  for (const [id, hash] of expected) {
    const stored = actual.get(id);
    if (stored === undefined) return `item ${id} is missing from the database`;
    if (stored !== hash) return `item ${id} does not match the JSON source`;
  }
  return null;
}

/**
 * Returns why falling back to the JSON index is unsafe, or null when the
 * SQLite store provably holds nothing that the JSON file would hide.
 *
 * A file that cannot be inspected (corrupt, locked, or not a vector database)
 * always blocks the fallback: it is never assumed empty. A newer schema is
 * rejected even when the items table is empty, because a future schema may
 * keep data in tables this version does not know, and a stored dimension that
 * differs from the configured one is rejected because the JSON index would
 * silently replace a store built for another embedding model.
 */
function sqliteFallbackBlocker(dbPath: string, dimension: number): string | null {
  let stats;
  try {
    stats = statSync(dbPath);
  } catch (error) {
    // Only a confirmed ENOENT means the database is absent. Any other error
    // (EACCES on a symlinked or inaccessible database, ELOOP, EIO, ...) may be
    // hiding a populated store, so it blocks the fallback instead of enabling
    // it.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `the SQLite path cannot be inspected (${(error as Error).message})`;
  }
  // A path that is not a regular file (for example a directory squatting on
  // it) cannot hold SQLite data, so it does not block the fallback.
  if (!stats.isFile()) return null;
  // A zero-byte file may still have committed data in a sibling -wal file, so
  // it is never assumed empty.
  if (stats.size === 0) return "the SQLite file exists but is empty (0 bytes), and committed data may live in its -wal file";

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const schema = db.prepare("SELECT MAX(version) AS version FROM schema_version").get() as
      | { version?: number | null }
      | undefined;
    const version = schema?.version ?? 0;
    if (version > SQLITE_SCHEMA_VERSION) {
      return `the SQLite schema version ${version} is newer than supported ${SQLITE_SCHEMA_VERSION}`;
    }
    const meta = db.prepare("SELECT value FROM meta WHERE key = 'dimension'").get() as { value?: string } | undefined;
    if (meta) {
      const stored = Number(meta.value);
      if (!Number.isInteger(stored) || stored !== dimension) {
        return `the SQLite store has dimension ${String(meta.value)}, expected ${dimension}`;
      }
    }
    const row = db.prepare("SELECT COUNT(*) AS count FROM items").get() as { count?: number } | undefined;
    if ((row?.count ?? 0) > 0) return `the SQLite store already has ${row?.count} items`;
    return null;
  } catch (error) {
    return `the SQLite file cannot be inspected (${(error as Error).message})`;
  } finally {
    try {
      db?.close();
    } catch {
      // A read-only probe has nothing to flush; closing twice is harmless.
    }
  }
}

/**
 * Why the SQLite path may already hold a store, or null when it is confirmed
 * absent (ENOENT) and a JSON write cannot become invisible.
 *
 * Only ENOENT means absent. An inaccessible path (EACCES on a symlinked or
 * permission-denied database) may hold data that a JSON write would hide, so it
 * is reported as blocking with the exact error instead of being treated as
 * absence.
 */
function sqlitePathBlocker(dbPath: string): string | null {
  try {
    return statSync(dbPath).isFile() ? "it is now a regular file" : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return `it cannot be inspected (${(error as Error).message})`;
  }
}

/**
 * JSON fallback used only while SQLite is unusable.
 *
 * Every mutation re-checks, under the migration lock, that the SQLite path
 * still cannot host a database, and performs the JSON write while holding that
 * lock. A concurrent SQLite open takes the same lock, so either it imports
 * this write (the JSON source is read inside its transaction) or this write is
 * refused. An acknowledged write can therefore never become invisible.
 */
class FallbackJsonBackend implements PersistenceBackend {
  readonly kind = "json" as const;
  private inner: JsonFileBackend;
  private migrationLockPath: string;
  private sqlitePath: string;
  private lockOptions: FileLockOptions;

  constructor(inner: JsonFileBackend, migrationLockPath: string, sqlitePath: string, lockOptions: FileLockOptions) {
    this.inner = inner;
    this.migrationLockPath = migrationLockPath;
    this.sqlitePath = sqlitePath;
    this.lockOptions = lockOptions;
  }

  get items(): Map<string, KnowledgeItem> {
    return this.inner.items;
  }

  private guarded(action: () => Promise<void>): Promise<void> {
    return withFileLock(
      this.migrationLockPath,
      async () => {
        const blocker = sqlitePathBlocker(this.sqlitePath);
        if (blocker !== null) {
          throw new Error(
            `Refusing to write to the JSON fallback: ${this.sqlitePath} may hold a SQLite store (${blocker}), so this fallback session has ended and the write could become invisible. Restart with the default SQLite backend.`
          );
        }
        await action();
      },
      this.lockOptions
    );
  }

  mutate(change: (items: Map<string, KnowledgeItem>) => void): Promise<void> {
    return this.guarded(() => this.inner.mutate(change));
  }

  remove(ids: string[]): Promise<void> {
    return this.guarded(() => this.inner.remove(ids));
  }

  sync(): void {
    this.inner.sync();
  }

  close(): void {
    this.inner.close();
  }
}

/**
 * Fall back to the JSON index only for a failed open, and only while holding
 * the migration lock.
 *
 * The JSON -> SQLite import commits and verifies its transaction before the
 * JSON file is renamed, so a failed import always leaves vector-store.json
 * intact; the fallback keeps such a deployment working instead of refusing to
 * start. It must never lose data, so it is refused when:
 * - the SQLite database may hold items, a newer schema, or another dimension
 *   (see sqliteFallbackBlocker),
 * - the JSON source does not load (there is nothing intact to fall back to),
 * - the failure is lock contention: another process may be migrating right
 *   now, and writing the JSON file concurrently could interleave with the
 *   import and its rename.
 * The migration lock makes the check and the fallback open atomic against a
 * concurrent migration in another process, and FallbackJsonBackend keeps
 * checking it for every later write.
 */
function fallBackToJson(
  config: VectorStoreConfig,
  lockOptions: FileLockOptions,
  error: unknown
): PersistenceBackend {
  const jsonPath = join(config.dataDir, JSON_FILE);
  const sqlitePath = join(config.dataDir, SQLITE_FILE);
  const migrationLockPath = join(config.dataDir, MIGRATION_LOCK_FILE);
  const message = (error as Error).message;
  if (!existsSync(jsonPath)) throw error;
  if (message.includes("Timed out waiting for lock") || message.includes("database is locked")) throw error;

  const decide = (): PersistenceBackend | undefined => {
    // Re-check under the lock: a migration that finished while we waited has
    // either populated SQLite or renamed the JSON file, and both make a
    // fallback unsafe or pointless.
    if (!existsSync(jsonPath)) return undefined;
    if (sqliteFallbackBlocker(sqlitePath, config.dimension) !== null) return undefined;
    try {
      return new FallbackJsonBackend(
        new JsonFileBackend(config.dataDir, config.dimension, lockOptions),
        migrationLockPath,
        sqlitePath,
        lockOptions
      );
    } catch (jsonError) {
      throw new Error(
        `Unable to open vector store ${config.dataDir}: SQLite failed (${message}) and the JSON fallback failed (${(jsonError as Error).message})`,
        { cause: error }
      );
    }
  };

  let fallback: PersistenceBackend | undefined;
  try {
    fallback = withFileLockSync(migrationLockPath, decide, lockOptions);
  } catch (lockError) {
    if (lockError === error || (lockError as Error).message?.startsWith("Unable to open vector store")) throw lockError;
    // Waiting for the lock failed: another process may still be migrating.
    throw error;
  }
  if (!fallback) throw error;
  logger.warn(
    { error, json: jsonPath, sqlite: sqlitePath },
    'SQLite vector store unavailable; continuing with the intact JSON index. Set vectorBackend to "json" to make this explicit'
  );
  return fallback;
}

function openSqliteOrFallBack(config: VectorStoreConfig): PersistenceBackend {
  const lockOptions: FileLockOptions = {
    timeoutMs: config.lockTimeoutMs,
    staleMs: config.lockStaleMs,
    retryMs: config.lockRetryMs,
  };
  try {
    return new SqliteVectorBackend(config.dataDir, config.dimension, config.busyTimeoutMs ?? 5000, {
      allowEmptyDatabase: config.allowEmptyDatabase,
      lock: lockOptions,
    });
  } catch (error) {
    return fallBackToJson(config, lockOptions, error);
  }
}

export class VectorStore {
  private backend: PersistenceBackend;
  private dimension: number;
  private minScore: number;

  constructor(config: VectorStoreConfig) {
    if (!Number.isInteger(config.dimension) || config.dimension <= 0) {
      throw new RangeError("dimension must be a positive integer");
    }
    this.dimension = config.dimension;
    this.minScore = config.minScore ?? DEFAULT_MIN_SCORE;
    if (typeof this.minScore !== "number" || !Number.isFinite(this.minScore) || this.minScore < -1 || this.minScore > 1) {
      throw new RangeError("minScore must be a finite number between -1 and 1");
    }

    const backend = config.backend ?? DEFAULT_VECTOR_BACKEND;
    if (backend === "sqlite") {
      this.backend = openSqliteOrFallBack(config);
    } else if (backend === "json") {
      this.backend = new JsonFileBackend(config.dataDir, config.dimension, {
        timeoutMs: config.lockTimeoutMs,
        staleMs: config.lockStaleMs,
        retryMs: config.lockRetryMs,
      });
    } else {
      throw new RangeError(`Unknown vector backend: ${String(backend)}`);
    }

    logger.info(
      { backend: this.backend.kind, dataDir: config.dataDir, minScore: this.minScore },
      `Using ${this.backend.kind.toUpperCase()}-persistent vector store`
    );
  }

  isPersistent(): boolean {
    return true;
  }

  async upsert(items: KnowledgeItem[]): Promise<void> {
    return withSpan("vector.upsert", async (_span) => {
      for (const item of items) {
        if (!item.id) throw new RangeError("Every knowledge item needs a non-empty id");
        const embedding = item.metadata["embedding"];
        if (embedding !== undefined) this.validateEmbedding(embedding, "item embedding");
      }
      return this.backend.mutate((next) => {
        for (const item of items) next.set(item.id, item);
      });
    });
  }

  /**
   * Cosine-similarity search over the in-memory index, ordered by descending
   * similarity and truncated to k. Only hits with score strictly greater than
   * the configured minScore are returned (default 0.1). Items without a usable
   * embedding score 0, so they are excluded by any positive cutoff and can be
   * returned only when minScore is negative. Pass minScore: -1 to always
   * return the top k.
   */
  async search(
    queryEmbedding: number[],
    options: { k?: number; filter?: { type?: string } } = {}
  ): Promise<KnowledgeItem[]> {
    return withSpan("vector.search", async (_span) => {
      this.validateEmbedding(queryEmbedding, "queryEmbedding");
      const k = options.k ?? 10;
      if (!Number.isInteger(k) || k <= 0) throw new RangeError("k must be a positive integer");
      const filterType = options.filter?.type;

      this.backend.sync();
      let results = Array.from(this.backend.items.values());
      if (filterType) results = results.filter((r) => r.type === filterType);

      const scored = results
        .map((item) => {
          const embedding = item.metadata["embedding"] as number[] | undefined;
          let similarity = 0;
          if (embedding && embedding.length === queryEmbedding.length) {
            similarity = this.cosineSimilarity(queryEmbedding, embedding);
          }
          return { ...item, score: similarity };
        })
        .filter((r) => r.score > this.minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, k);

      return scored;
    });
  }

  /**
   * Keyword search over the stored items, independent of embeddings. It exists
   * for the documented fallback when the embedding model cannot run (offline,
   * missing model): results are honest lexical matches, never vector scores.
   * Items indexed without embeddings remain findable here.
   */
  async searchText(
    text: string,
    options: { k?: number; filter?: { type?: string } } = {}
  ): Promise<KnowledgeItem[]> {
    return withSpan("vector.search_text", async (_span) => {
      const terms = lexicalTerms(text);
      const k = options.k ?? 10;
      if (!Number.isInteger(k) || k <= 0) throw new RangeError("k must be a positive integer");
      if (terms.length === 0) return [];

      this.backend.sync();
      const filterType = options.filter?.type;
      const scored: KnowledgeItem[] = [];
      for (const item of this.backend.items.values()) {
        if (filterType && item.type !== filterType) continue;
        const score = lexicalScore(item, terms);
        if (score > 0) scored.push({ ...item, score });
      }
      return scored
        .sort((left, right) => right.score - left.score || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
        .slice(0, k);
    });
  }

  private cosineSimilarity(a: readonly number[], b: readonly number[]): number {
    if (a.length !== b.length) return 0;
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
      const ai = a[i];
      const bi = b[i];
      if (ai === undefined || bi === undefined) continue;
      dot += ai * bi;
      normA += ai * ai;
      normB += bi * bi;
    }
    if (normA === 0 || normB === 0) return 0;
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  async delete(ids: string[]): Promise<void> {
    return this.backend.remove(ids);
  }

  /**
   * Stored items among `ids`. It syncs with other processes first, so it is
   * safe for idempotency checks in a cross-process bootstrap: callers compare
   * content hashes and embedding presence instead of blindly re-indexing.
   */
  async stored(ids: string[]): Promise<KnowledgeItem[]> {
    this.backend.sync();
    const items: KnowledgeItem[] = [];
    for (const id of ids) {
      const item = this.backend.items.get(id);
      if (item) items.push(item);
    }
    return items;
  }

  async count(): Promise<number> {
    this.backend.sync();
    return this.backend.items.size;
  }

  close(): void {
    this.backend.close();
  }

  private validateEmbedding(value: unknown, name: string): asserts value is number[] {
    assertEmbedding(value, this.dimension, name);
  }
}
