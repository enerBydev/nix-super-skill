// Cross-process safety: several OS processes write the same store concurrently.
// The JSON backend relies on the file lock; the SQLite backend relies on
// WAL + busy_timeout, and the JSON -> SQLite migration runs under a single
// cross-process lock. Either way no committed write may be lost.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VectorStore, VectorBackendKind } from "../../src/core/vector-store.js";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_VECTOR_STORE = resolve(HERE, "../../dist/core/vector-store.js");
const DIMENSION = 8;

function childCode(backend: VectorBackendKind, dataDir: string, worker: number, writes: number): string {
  return `
    const { VectorStore } = await import(${JSON.stringify(pathToFileURL(DIST_VECTOR_STORE).href)});
    const store = new VectorStore({ dataDir: ${JSON.stringify(dataDir)}, dimension: ${DIMENSION}, backend: ${JSON.stringify(backend)} });
    for (let index = 0; index < ${writes}; index += 1) {
      const id = "w${worker}-" + index;
      await store.upsert([{
        id,
        type: "package",
        title: id,
        content: id,
        source: "child",
        score: 0,
        metadata: { embedding: new Array(${DIMENSION}).fill(0.25) },
      }]);
    }
    store.close();
  `;
}

function runChild(backend: VectorBackendKind, dataDir: string, worker: number, writes: number): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode(backend, dataDir, worker, writes)], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`Child ${worker} exited with ${code}: ${stderr}`));
    });
  });
}

/**
 * Spawn several processes that all open a SQLite store at the same moment, so
 * exactly one of them wins the migration and the rest must wait and then find
 * the imported index instead of racing it.
 */
function runMigrationChild(dataDir: string, seed: number): Promise<number> {
  const code = `
    const { VectorStore } = await import(${JSON.stringify(pathToFileURL(DIST_VECTOR_STORE).href)});
    // Spread the starts slightly to widen the race window without making the
    // test slow; all children still overlap inside the migration.
    const start = Date.now() + ${seed} * 5;
    while (Date.now() < start) {}
    const store = new VectorStore({ dataDir: ${JSON.stringify(dataDir)}, dimension: ${DIMENSION}, backend: "sqlite" });
    const count = await store.count();
    store.close();
    process.stdout.write("\\nRESULT:" + count + "\\n");
  `;
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (exitCode) => {
      const match = /RESULT:(\d+)/.exec(stdout);
      if (exitCode === 0 && match) resolvePromise(Number(match[1]));
      else reject(new Error(`Migration child exited with ${exitCode}: ${stderr || stdout}`));
    });
  });
}

function item(id: string, fill = 0.25): object {
  return {
    id,
    type: "package",
    title: id,
    content: id,
    source: "seed",
    score: 0,
    metadata: { embedding: new Array(DIMENSION).fill(fill) },
  };
}

async function seedJsonIndex(dataDir: string, count: number): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, index) => `seed-${index}`);
  await writeFile(
    join(dataDir, "vector-store.json"),
    JSON.stringify({ version: 1, dimension: DIMENSION, items: ids.map((id) => item(id)) })
  );
  return ids;
}

for (const backend of ["json", "sqlite"] as VectorBackendKind[]) {
  describe(`VectorStore multi-process writers (${backend})`, () => {
    let tempDir: string;

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), `nix-vs-proc-${backend}-`));
    });

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true });
    });

    it("keeps every write from four concurrent processes", async () => {
      const workers = 4;
      const writes = 6;
      await Promise.all(Array.from({ length: workers }, (_, worker) => runChild(backend, tempDir, worker, writes)));

      const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend });
      try {
        expect(await store.count()).toBe(workers * writes);
        const hits = await store.search(new Array(DIMENSION).fill(0.25), { k: 100 });
        expect(hits).toHaveLength(workers * writes);
      } finally {
        store.close();
      }
    });

    it("does not lose a parent write racing child processes", async () => {
      const writes = 5;
      const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend });
      try {
        const children = Promise.all([0, 1].map((worker) => runChild(backend, tempDir, worker, writes)));
        for (let index = 0; index < writes; index += 1) {
          const id = `parent-${index}`;
          await store.upsert([
            { id, type: "package", title: id, content: id, source: "parent", score: 0, metadata: { embedding: new Array(DIMENSION).fill(0.5) } },
          ]);
        }
        await children;
      } finally {
        store.close();
      }

      // Reopen to observe what other processes committed: the JSON backend's
      // in-memory view only refreshes on mutation, matching historical behavior.
      const reopened = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend });
      try {
        expect(await reopened.count()).toBe(writes * 3);
      } finally {
        reopened.close();
      }
    }, 60000);
  });
}

describe("VectorStore multi-process first-open migration (sqlite)", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-vs-migrate-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("imports a JSON index exactly once when twelve processes open concurrently", async () => {
    // 3000 items and 12 openers reliably reproduced the original race: some
    // openers failed with UNIQUE constraint errors while others committed a
    // partial import.
    const seeded = 3000;
    const ids = await seedJsonIndex(tempDir, seeded);

    const counts = await Promise.all(Array.from({ length: 12 }, (_, seed) => runMigrationChild(tempDir, seed)));

    // Every opener must observe the complete imported index: no UNIQUE
    // constraint failure, no opener that committed a partial import.
    expect(counts).toEqual(new Array(12).fill(seeded));

    const store = new VectorStore({ dataDir: tempDir, dimension: DIMENSION, backend: "sqlite", minScore: -1 });
    try {
      expect(await store.count()).toBe(seeded);
      const hits = await store.search(new Array(DIMENSION).fill(0.25), { k: seeded + 10 });
      expect(hits.map((hit) => hit.id).sort()).toEqual([...ids].sort());
    } finally {
      store.close();
    }

    // The JSON source is retired only after the verified commit.
    await expect(readFile(join(tempDir, "vector-store.json"))).rejects.toThrow();
    const migrated = JSON.parse(await readFile(join(tempDir, "vector-store.json.migrated"), "utf8")) as {
      items: Array<{ id: string }>;
    };
    expect(migrated.items).toHaveLength(seeded);
  }, 60000);
});
