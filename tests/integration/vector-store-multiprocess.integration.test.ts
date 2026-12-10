// Cross-process safety: several OS processes write the same store concurrently.
// The JSON backend relies on the file lock; the SQLite backend relies on
// WAL + busy_timeout. Either way no committed write may be lost.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { VectorStore, VectorBackendKind } from "../../src/core/vector-store.js";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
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
