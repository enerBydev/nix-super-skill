// Cross-process safety for the SQLite graph store.
//
// Concurrent first opens of a brand-new graph used to fail intermittently with
// "database is locked": SQLite does not invoke the busy handler while changing
// the journal mode, and several processes racing on `journal_mode = WAL` plus
// the schema DDL lost against each other. Initialization is now serialized by a
// cross-process file lock, so every opener must succeed and every write made by
// an opener must survive.

import { describe, it, expect, afterEach } from "vitest";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { GraphDB } from "../../src/core/graph-db.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_GRAPH_DB = resolve(HERE, "../../dist/core/graph-db.js");

/**
 * Child that opens the graph at a synchronized instant and writes one node.
 * The barrier widens the race window so the test is deterministic instead of
 * depending on scheduler luck.
 */
function childCode(dataDir: string, startAt: number, worker: string): string {
  return `
    const { GraphDB } = await import(${JSON.stringify(pathToFileURL(DIST_GRAPH_DB).href)});
    while (Date.now() < ${startAt}) {}
    const graph = new GraphDB({ dataDir: ${JSON.stringify(dataDir)} });
    if (!graph.isAvailable()) {
      console.error("FAIL: graph unavailable after concurrent first open");
      process.exit(1);
    }
    await graph.upsertNode("Worker", { name: ${JSON.stringify(worker)} });
    graph.close();
  `;
}

function runChild(dataDir: string, startAt: number, worker: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", childCode(dataDir, startAt, worker)], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) return resolvePromise();
      reject(new Error(`Worker ${worker} exited with ${code}: ${stderr}`));
    });
  });
}

describe("GraphDB multi-process first open (sqlite)", () => {
  let tempDir: string;

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("opens one brand-new graph from eight processes with no lock failures and no lost writes", async () => {
    const workers = 8;
    const rounds = 3;

    for (let round = 1; round <= rounds; round += 1) {
      tempDir = await mkdtemp(join(tmpdir(), `nix-graph-proc-${round}-`));
      const startAt = Date.now() + 300;
      await Promise.all(
        Array.from({ length: workers }, (_, index) => runChild(tempDir, startAt, `w${round}-${index}`))
      );

      const reopened = new GraphDB({ dataDir: tempDir });
      try {
        expect(reopened.isAvailable()).toBe(true);
        // Every opener wrote exactly one node: a lost write means an opener
        // silently failed after reporting success.
        expect(reopened.getStats().nodes).toBe(workers);
      } finally {
        reopened.close();
      }
    }
  }, 60000);

  it("keeps writes from two concurrently open instances in one process", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-graph-instances-"));
    const first = new GraphDB({ dataDir: tempDir });
    const second = new GraphDB({ dataDir: tempDir });
    try {
      expect(first.isAvailable()).toBe(true);
      expect(second.isAvailable()).toBe(true);
      await first.upsertNode("Module", { name: "first" });
      await second.upsertNode("Module", { name: "second" });
    } finally {
      first.close();
      second.close();
    }

    const reopened = new GraphDB({ dataDir: tempDir });
    try {
      expect(reopened.getStats().nodes).toBe(2);
    } finally {
      reopened.close();
    }
  }, 30000);
});
