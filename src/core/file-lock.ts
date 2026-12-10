// Cross-process file lock shared by the JSON vector store and the SQLite
// migration. A lock file is created with O_EXCL and holds a JSON record with an
// owner token, pid and creation time.
//
// Stale locks (dead owner, or unreadable content older than staleMs) are
// reclaimed only by the holder of a separate `.claim` file, and the lock's
// identity is re-checked immediately before it is unlinked. Because every
// takeover goes through the claim, no two processes can both judge the same
// lock stale, and a lock recreated after inspection is never deleted.
//
// Both an async and a sync entry point are provided: the JSON backend mutates
// asynchronously, while the SQLite migration runs inside a synchronous
// constructor. Only waiting for the lock differs between them; the lock
// bookkeeping is a handful of local syscalls.

import {
  closeSync,
  fstatSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from "node:fs";
import { randomUUID } from "node:crypto";

export interface FileLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  retryMs?: number;
}

interface LockRecord {
  token: string;
  pid: number;
  createdAt: number;
}

/**
 * Identity of a lock file at one instant. Two snapshots are equal only if they
 * describe the same file: a lock recreated between inspection and takeover has
 * a different inode, so it can never be mistaken for the inspected one.
 */
interface LockSnapshot {
  record?: Partial<LockRecord>;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

interface LockHandle {
  token: string;
  dev: number;
  ino: number;
}

function parseLockRecord(text: string): Partial<LockRecord> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null) return parsed as Partial<LockRecord>;
  } catch {
    // Unreadable or invalid content: a crashed writer may have left an empty or
    // truncated file. Fall back to the file's mtime to decide whether it is stale.
  }
  return undefined;
}

function snapshotFrom(record: Partial<LockRecord> | undefined, info: Stats): LockSnapshot {
  return { record, dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs };
}

function isStale(lock: LockSnapshot, staleMs: number): boolean {
  const { record } = lock;
  if (record && typeof record.pid === "number") {
    try {
      process.kill(record.pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
      // EPERM: the process exists but cannot be signalled; treat it as alive.
      return false;
    }
  }

  if (record && typeof record.createdAt === "number" && Date.now() - record.createdAt > staleMs) {
    return true;
  }

  return Date.now() - lock.mtimeMs > staleMs;
}

function sameLock(a: LockSnapshot, b: LockSnapshot): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.record?.token === b.record?.token
  );
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function inspectLock(lockPath: string): LockSnapshot | null {
  let info: Stats;
  try {
    info = statSync(lockPath);
  } catch {
    return null;
  }
  let text = "";
  try {
    text = readFileSync(lockPath, "utf8");
  } catch {
    // Keep the identity we already have; parseLockRecord falls back to mtime.
  }
  return snapshotFrom(parseLockRecord(text), info);
}

/** Create the lock file, or return null when another process holds it. */
function tryCreateLock(lockPath: string, token: string): LockHandle | null {
  let fd: number;
  try {
    fd = openSync(lockPath, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw error;
  }
  try {
    writeFileSync(fd, JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
    const info = fstatSync(fd);
    return { token, dev: info.dev, ino: info.ino };
  } catch (error) {
    try {
      unlinkSync(lockPath);
    } catch {
      // Already gone.
    }
    throw error;
  } finally {
    closeSync(fd);
  }
}

/** Release only a lock that still carries our token and inode. */
function releaseLock(lockPath: string, handle: LockHandle): void {
  const current = inspectLock(lockPath);
  if (current && current.record?.token === handle.token && current.dev === handle.dev && current.ino === handle.ino) {
    try {
      unlinkSync(lockPath);
    } catch {
      // Already gone.
    }
  }
}

/**
 * Reclaim a stale `.claim` file left by a crashed claimer. A claim whose owner
 * is alive is never reclaimed, so at most one live process believes it holds
 * the claim. The rename is atomic and the identity is verified afterwards: a
 * claim recreated meanwhile is put back, never deleted.
 */
function reclaimStaleClaim(claimPath: string, staleMs: number): void {
  const inspected = inspectLock(claimPath);
  if (!inspected || !isStale(inspected, staleMs)) return;
  const rechecked = inspectLock(claimPath);
  if (!rechecked || !sameLock(inspected, rechecked) || !isStale(rechecked, staleMs)) return;

  const claimed = `${claimPath}.${process.pid}.${randomUUID()}.reclaim`;
  try {
    renameSync(claimPath, claimed);
  } catch {
    return;
  }
  const taken = inspectLock(claimed);
  if (taken && sameLock(rechecked, taken)) {
    try {
      unlinkSync(claimed);
    } catch {
      // Already gone.
    }
    return;
  }
  try {
    linkSync(claimed, claimPath);
    unlinkSync(claimed);
  } catch {
    // A newer claim already exists; leave it alone.
  }
}

/**
 * Reclaim the data lock if it is stale. Returns true when a stale lock was
 * removed and the caller should retry acquiring it.
 *
 * Takeover is serialized by the claim file, and the data lock is unlinked only
 * by the claim holder. While the stale lock exists nobody can create a fresh
 * one (O_EXCL), so the lock cannot be replaced between the final identity check
 * and the unlink: a lock recreated after inspection is never deleted.
 */
function takeOverStaleLock(lockPath: string, staleMs: number): boolean {
  const claimPath = `${lockPath}.claim`;
  const claim = tryCreateLock(claimPath, `${process.pid}:${randomUUID()}`);
  if (!claim) {
    reclaimStaleClaim(claimPath, staleMs);
    return false;
  }
  try {
    const inspected = inspectLock(lockPath);
    if (!inspected || !isStale(inspected, staleMs)) return false;

    // Re-check identity immediately before the unlink.
    const rechecked = inspectLock(lockPath);
    if (!rechecked || !sameLock(inspected, rechecked) || !isStale(rechecked, staleMs)) return false;

    try {
      unlinkSync(lockPath);
    } catch {
      return false; // The owner released it first.
    }
    return true;
  } finally {
    releaseLock(claimPath, claim);
  }
}

export async function withFileLock<T>(
  lockPath: string,
  action: () => Promise<T>,
  options: FileLockOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const staleMs = options.staleMs ?? 120_000;
  const retryMs = options.retryMs ?? 50;
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + timeoutMs;
  let handle: LockHandle | null = null;

  while (!handle) {
    handle = tryCreateLock(lockPath, token);
    if (handle) break;
    if (!takeOverStaleLock(lockPath, staleMs)) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }

  try {
    return await action();
  } finally {
    releaseLock(lockPath, handle);
  }
}

/**
 * Synchronous variant of {@link withFileLock}, for code that runs before the
 * event loop can turn (the SQLite migration inside the VectorStore constructor).
 */
export function withFileLockSync<T>(lockPath: string, action: () => T, options: FileLockOptions = {}): T {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const staleMs = options.staleMs ?? 120_000;
  const retryMs = options.retryMs ?? 50;
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + timeoutMs;
  let handle: LockHandle | null = null;

  while (!handle) {
    handle = tryCreateLock(lockPath, token);
    if (handle) break;
    if (!takeOverStaleLock(lockPath, staleMs)) {
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
      sleepSync(retryMs);
    }
  }

  try {
    return action();
  } finally {
    releaseLock(lockPath, handle);
  }
}
