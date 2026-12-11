// Small helpers shared by the SQLite-backed stores (vector store and graph).
//
// `node:sqlite` does not expose a busy handler configuration beyond the
// `busy_timeout` pragma, and SQLite deliberately does not invoke the busy
// handler while changing the journal mode. Concurrent first opens of a
// brand-new database therefore need an explicit retry around `journal_mode`.

import type { DatabaseSync } from "node:sqlite";

/** True when an error is SQLite reporting a locked/busy database. */
export function isLockedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("database is locked") || message.includes("database is busy");
}

/**
 * Switch a database to WAL mode, retrying while another connection holds a
 * lock that SQLite's busy handler cannot wait on. `busy_timeout` should
 * already be set on the connection.
 */
export function enableWal(db: DatabaseSync, busyTimeoutMs: number): void {
  const deadline = Date.now() + busyTimeoutMs;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isLockedError(error) || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
}
