import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withFileLock } from "../../../src/core/file-lock.js";

let tempDir: string;
let lockPath: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "file-lock-"));
  lockPath = join(tempDir, "resource.lock");
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("withFileLock", () => {
  it("serializes concurrent critical sections", async () => {
    let active = 0;
    let maxActive = 0;
    const completed: number[] = [];

    await Promise.all(Array.from({ length: 5 }, (_, index) => withFileLock(lockPath, async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      completed.push(index);
      active -= 1;
    }, { retryMs: 5 })));

    expect(maxActive).toBe(1);
    expect(completed).toHaveLength(5);
  });

  it("releases the lock after an error", async () => {
    await expect(withFileLock(lockPath, async () => {
      throw new Error("boom");
    })).rejects.toThrow("boom");

    await expect(withFileLock(lockPath, async () => "ok")).resolves.toBe("ok");
  });

  it("times out without deleting a live foreign lock", async () => {
    const foreign = JSON.stringify({ token: "foreign", pid: process.pid, createdAt: Date.now() });
    await writeFile(lockPath, foreign);

    await expect(withFileLock(lockPath, async () => undefined, { timeoutMs: 50, retryMs: 10 }))
      .rejects.toThrow("Timed out waiting for lock");
    expect(await readFile(lockPath, "utf8")).toBe(foreign);
  });

  it("removes a stale lock from a dead process", async () => {
    await writeFile(lockPath, JSON.stringify({ token: "stale", pid: 999_999_999, createdAt: Date.now() - 1_000_000 }));

    await expect(withFileLock(lockPath, async () => "recovered", { retryMs: 5 })).resolves.toBe("recovered");
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  });

  it("removes its own lock after completion", async () => {
    await withFileLock(lockPath, async () => undefined);
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  });

  it("recovers an old empty lock left by a crashed process", async () => {
    await writeFile(lockPath, "");
    const old = new Date(Date.now() - 1_000_000);
    await utimes(lockPath, old, old);

    await expect(withFileLock(lockPath, async () => "recovered", { retryMs: 5 })).resolves.toBe("recovered");
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  });

  it("recovers an old truncated lock left by a crashed process", async () => {
    await writeFile(lockPath, '{"token":"trunc');
    const old = new Date(Date.now() - 1_000_000);
    await utimes(lockPath, old, old);

    await expect(withFileLock(lockPath, async () => "recovered", { retryMs: 5 })).resolves.toBe("recovered");
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  });

  it("times out without deleting a recent empty lock", async () => {
    await writeFile(lockPath, "");

    await expect(withFileLock(lockPath, async () => undefined, { timeoutMs: 100, retryMs: 10 }))
      .rejects.toThrow("Timed out waiting for lock");
    expect(await readFile(lockPath, "utf8")).toBe("");
  });
});
