import { open, readFile, unlink } from "node:fs/promises";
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
  try {
    const record = JSON.parse(await readFile(lockPath, "utf8")) as Partial<LockRecord>;
    if (typeof record.createdAt === "number" && Date.now() - record.createdAt > staleMs) return true;
    if (typeof record.pid === "number") {
      try {
        process.kill(record.pid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    }
    return false;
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
