import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withFileLock } from "../../../src/core/file-lock.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_FILE_LOCK = resolve(HERE, "../../../dist/core/file-lock.js");

let tempDir: string;
let lockPath: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "file-lock-"));
  lockPath = join(tempDir, "resource.lock");
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

/**
 * Spawn a process that takes the lock, reports it, then waits forever. The
 * parent kills it with SIGKILL, leaving a stale lock owned by a dead pid.
 */
function spawnHolder(): Promise<{ child: ReturnType<typeof spawn>; ready: Promise<void> }> {
  const code = `
    const { withFileLock } = await import(${JSON.stringify(pathToFileURL(DIST_FILE_LOCK).href)});
    await withFileLock(${JSON.stringify(lockPath)}, async () => {
      process.stdout.write("locked\\n");
      // A pending promise alone does not keep the event loop alive, so hold
      // the lock with a real timer until the parent kills this process.
      await new Promise(() => { setInterval(() => {}, 1000); });
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("locked")) resolveReady();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", rejectReady);
    child.on("exit", (exitCode) => {
      if (!stdout.includes("locked")) rejectReady(new Error(`Holder exited with ${exitCode}: ${stderr}`));
    });
  });
  return Promise.resolve({ child, ready });
}

function waitForExit(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveExit) => child.on("exit", () => resolveExit()));
}

/**
 * Spawn a process that acquires the lock and appends its worker id to a shared
 * log inside the critical section. If the lock is ever held by two processes,
 * the log interleaves and the test detects it.
 */
function spawnWriter(worker: number): Promise<void> {
  const code = `
    const { withFileLock } = await import(${JSON.stringify(pathToFileURL(DIST_FILE_LOCK).href)});
    const { appendFileSync } = await import("node:fs");
    await withFileLock(${JSON.stringify(lockPath)}, async () => {
      appendFileSync(${JSON.stringify(join(tempDir, "critical.log"))}, "start ${worker}\\n");
      await new Promise((r) => setTimeout(r, 20));
      appendFileSync(${JSON.stringify(join(tempDir, "critical.log"))}, "end ${worker}\\n");
    }, { retryMs: 2 });
  `;
  return new Promise((resolveWriter, rejectWriter) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", rejectWriter);
    child.on("exit", (exitCode) => {
      if (exitCode === 0) resolveWriter();
      else rejectWriter(new Error(`Writer ${worker} exited with ${exitCode}: ${stderr}`));
    });
  });
}

/** Returns the largest number of workers concurrently inside the critical section. */
async function maxConcurrentCriticalSections(): Promise<number> {
  const log = await readFile(join(tempDir, "critical.log"), "utf8");
  let active = 0;
  let maxActive = 0;
  for (const line of log.trim().split("\n")) {
    active += line.startsWith("start") ? 1 : -1;
    maxActive = Math.max(maxActive, active);
  }
  expect(active).toBe(0); // Every start has a matching end.
  return maxActive;
}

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

describe("withFileLock multi-process", () => {
  it("takes over the lock of a SIGKILLed holder", async () => {
    const { child, ready } = await spawnHolder();
    try {
      await ready;
      // The holder is alive: the lock must not be stolen.
      await expect(withFileLock(lockPath, async () => undefined, { timeoutMs: 100, retryMs: 10 }))
        .rejects.toThrow("Timed out waiting for lock");
    } finally {
      child.kill("SIGKILL");
      await waitForExit(child);
    }

    // The holder is dead: its lock is stale and must be recovered.
    await expect(withFileLock(lockPath, async () => "recovered", { retryMs: 5 })).resolves.toBe("recovered");
    await expect(readFile(lockPath, "utf8")).rejects.toThrow();
  }, 30000);

  it("never lets two of 16 processes enter the critical section at once", async () => {
    await Promise.all(Array.from({ length: 16 }, (_, worker) => spawnWriter(worker)));
    expect(await maxConcurrentCriticalSections()).toBe(1);
  }, 60000);

  it("never lets two processes enter at once after a crashed holder leaves a stale lock", async () => {
    // Several rounds because the original race is probabilistic: with a stale
    // lock present, two waiters could both judge it stale and the second one
    // unlinked the fresh lock of the first, letting two writers in at once.
    for (let round = 0; round < 5; round += 1) {
      await rm(join(tempDir, "critical.log"), { force: true });
      const { child, ready } = await spawnHolder();
      try {
        await ready;
      } finally {
        child.kill("SIGKILL");
        await waitForExit(child);
      }
      // The holder is dead but its lock file is still on disk.
      await readFile(lockPath, "utf8");

      await Promise.all(Array.from({ length: 16 }, (_, worker) => spawnWriter(worker)));
      expect(await maxConcurrentCriticalSections(), `round ${round}`).toBe(1);
    }
  }, 120000);
});
