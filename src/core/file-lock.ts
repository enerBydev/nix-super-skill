import { open, readFile, stat, unlink } from "node:fs/promises";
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

async function isStale(lockPath: string, staleMs: number): Promise<boolean> {
  let record: Partial<LockRecord> | undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(lockPath, "utf8"));
    if (typeof parsed === "object" && parsed !== null) record = parsed as Partial<LockRecord>;
  } catch {
    // Unreadable or invalid content: a crashed writer may have left an empty or
    // truncated file. Fall back to the file's mtime to decide whether it is stale.
  }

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

  try {
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > staleMs;
  } catch {
    return false;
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
  let handle;

  while (!handle) {
    try {
      handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify({ token, pid: process.pid, createdAt: Date.now() }));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await isStale(lockPath, staleMs)) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for lock ${lockPath}`);
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }

  try {
    return await action();
  } finally {
    await handle.close().catch(() => undefined);
    try {
      const record = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockRecord>;
      if (record.token === token) await unlink(lockPath);
    } catch {
      // The lock was already removed or replaced; never delete a foreign lock.
    }
  }
}
