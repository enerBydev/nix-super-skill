#!/usr/bin/env node
// Opt-in scale benchmark for the JSON-backed VectorStore.
//
// Each size runs in its own child process so memory numbers are not polluted by
// previously loaded indexes. The parent aggregates the results and writes
// artifacts/vector-store-benchmark.json.
//
// Usage: npm run build && npm run bench:vector
// Env:   VECTOR_BENCH_SIZES=1000,10000,50000
//        VECTOR_BENCH_QUERIES=30
//        VECTOR_BENCH_K=10
//        VECTOR_BENCH_DIMENSION=768

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cpus, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const DIST_VECTOR_STORE = join(ROOT, "dist/core/vector-store.js");
const DIST_FILE_LOCK = join(ROOT, "dist/core/file-lock.js");
const SIZES = (process.env["VECTOR_BENCH_SIZES"] ?? "1000,10000,50000")
  .split(",")
  .map((value) => Number.parseInt(value.trim(), 10))
  .filter((value) => Number.isInteger(value) && value > 0);
const QUERIES = Number.parseInt(process.env["VECTOR_BENCH_QUERIES"] ?? "30", 10);
const BACKEND = process.env["VECTOR_BENCH_BACKEND"] ?? "json";
const K = Number.parseInt(process.env["VECTOR_BENCH_K"] ?? "10", 10);
const DIMENSION = Number.parseInt(process.env["VECTOR_BENCH_DIMENSION"] ?? "768", 10);
const TYPES = ["option", "package", "module", "example", "pattern"];

function parseFlag(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), 1 | value);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function makeEmbedding(random, dimension) {
  const embedding = new Array(dimension);
  for (let index = 0; index < dimension; index += 1) {
    embedding[index] = Math.round((random() * 2 - 1) * 1e6) / 1e6;
  }
  return embedding;
}

function makeItem(id, embedding, type) {
  return {
    id,
    type,
    title: `Synthetic item ${id}`,
    content: `Synthetic knowledge item ${id} used to measure vector store scale limits.`,
    source: "benchmark",
    score: 0,
    metadata: { embedding },
  };
}

async function seedStore(dataDir, size, queryCount) {
  const stream = createWriteStream(join(dataDir, "vector-store.json"));
  const write = async (chunk) => {
    if (!stream.write(chunk)) await once(stream, "drain");
  };
  const random = mulberry32(0x9e3779b9 ^ size);
  const queries = [];
  const chunkSize = 500;
  let buffer = [];
  let first = true;

  await write(`{"version":1,"dimension":${DIMENSION},"items":[`);
  for (let index = 0; index < size; index += 1) {
    const embedding = makeEmbedding(random, DIMENSION);
    if (index < queryCount) queries.push(embedding.slice());
    buffer.push(JSON.stringify(makeItem(`item-${index}`, embedding, TYPES[index % TYPES.length])));
    if (buffer.length >= chunkSize) {
      await write(`${first ? "" : ","}${buffer.join(",")}`);
      first = false;
      buffer = [];
    }
  }
  if (buffer.length > 0) await write(`${first ? "" : ","}${buffer.join(",")}`);
  await write("]}");
  stream.end();
  await once(stream, "finish");
  return queries;
}

function percentile(sortedSamples, value) {
  if (sortedSamples.length === 0) return null;
  const rank = Math.ceil((value / 100) * sortedSamples.length) - 1;
  return sortedSamples[Math.min(Math.max(rank, 0), sortedSamples.length - 1)];
}

function summarize(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    minMs: sorted[0] ?? null,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? null,
  };
}

function median(samples) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted.length === 0 ? null : sorted[Math.floor(sorted.length / 2)];
}

async function waitForLine(stream, expected) {
  let seen = "";
  for await (const chunk of stream) {
    seen += chunk.toString();
    if (seen.includes(expected)) return;
  }
  throw new Error(`child exited before printing ${expected}`);
}

async function measureContendedUpsert(store, dataDir, item) {
  const lockPath = join(dataDir, "vector-store.lock");
  const fileLockUrl = pathToFileURL(DIST_FILE_LOCK).href;
  const code = `
    import { withFileLock } from ${JSON.stringify(fileLockUrl)};
    await withFileLock(${JSON.stringify(lockPath)}, async () => {
      console.log("LOCKED");
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  try {
    await waitForLine(child.stdout, "LOCKED");
    const start = performance.now();
    await store.upsert([item]);
    return performance.now() - start;
  } finally {
    child.kill();
    await exited;
  }
}

async function runSize(size, resultFile, backend = "json") {
  const { VectorStore } = await import(pathToFileURL(DIST_VECTOR_STORE).href);
  const dataDir = mkdtempSync(join(tmpdir(), `nix-vector-bench-${backend}-${size}-`));
  try {
    const queries = await seedStore(dataDir, size, Math.max(QUERIES, 2));
    const fileBytes = statSync(join(dataDir, "vector-store.json")).size;

    const loadStart = performance.now();
    let store = new VectorStore({ dataDir, dimension: DIMENSION, backend });
    let firstOpenMs = performance.now() - loadStart;
    let migrationMs = null;
    if (backend !== "json") {
      // The first open imports the seeded JSON index; measure the warm reopen
      // separately so one-time migration time is not mistaken for load time.
      migrationMs = firstOpenMs;
      store.close();
      const reopenStart = performance.now();
      store = new VectorStore({ dataDir, dimension: DIMENSION, backend });
      firstOpenMs = performance.now() - reopenStart;
    }
    const loadMs = firstOpenMs;
    const memoryAfterLoad = process.memoryUsage();

    // Warm up, then measure every query.
    await store.search(queries[0], { k: K });
    await store.search(queries[1], { k: K });
    const searchSamples = [];
    for (const query of queries) {
      const start = performance.now();
      await store.search(query, { k: K });
      searchSamples.push(performance.now() - start);
    }

    const filteredSearchSamples = [];
    for (const query of queries.slice(0, Math.max(3, Math.floor(queries.length / 4)))) {
      const start = performance.now();
      await store.search(query, { k: K, filter: { type: "option" } });
      filteredSearchSamples.push(performance.now() - start);
    }

    // One upsert rewrites the whole JSON file, so a second sample is enough to
    // show variance without doubling an already expensive run.
    const upsertSamples = [];
    for (let index = 0; index < 2; index += 1) {
      const item = makeItem(`upsert-${index}`, makeEmbedding(mulberry32(size + index), DIMENSION), "package");
      const start = performance.now();
      await store.upsert([item]);
      upsertSamples.push(performance.now() - start);
    }

    let batchUpsertMs = null;
    if (size <= 10000) {
      const batch = Array.from({ length: 100 }, (_, index) =>
        makeItem(`batch-${index}`, makeEmbedding(mulberry32(size + 100 + index), DIMENSION), "example")
      );
      const start = performance.now();
      await store.upsert(batch);
      batchUpsertMs = performance.now() - start;
    }

    const contendedUpsertMs =
      backend === "json" && size === SIZES[0]
        ? await measureContendedUpsert(
            store,
            dataDir,
            makeItem("contended", makeEmbedding(mulberry32(size + 999), DIMENSION), "package")
          )
        : null;

    const memoryAfterSearch = process.memoryUsage();
    const result = {
      size,
      backend,
      dimension: DIMENSION,
      fileBytes,
      loadMs,
      migrationMs,
      search: summarize(searchSamples),
      filteredSearch: summarize(filteredSearchSamples),
      upsert: {
        medianMs: median(upsertSamples),
        samplesMs: upsertSamples,
        batchOf100Ms: batchUpsertMs,
        contendedMs: contendedUpsertMs,
      },
      memory: {
        heapUsedAfterLoadMb: memoryAfterLoad.heapUsed / 1024 / 1024,
        rssAfterLoadMb: memoryAfterLoad.rss / 1024 / 1024,
        heapUsedAfterSearchMb: memoryAfterSearch.heapUsed / 1024 / 1024,
        maxRssMb: process.resourceUsage().maxRSS / 1024,
      },
    };
    store.close();
    writeFileSync(resultFile, JSON.stringify(result));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

function formatBytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatMs(value) {
  return value === null || value === undefined ? "n/a" : `${value.toFixed(1)} ms`;
}

async function runParent() {
  if (!existsSync(DIST_VECTOR_STORE)) {
    console.error("dist/ is missing; run `npm run build` before `npm run bench:vector`.");
    process.exit(1);
  }
  if (SIZES.length === 0) {
    console.error("VECTOR_BENCH_SIZES did not contain any positive integer size.");
    process.exit(1);
  }

  const results = [];
  for (const size of SIZES) {
    console.log(`Running vector store benchmark at ${size.toLocaleString("en-US")} items...`);
    const resultFile = join(tmpdir(), `nix-vector-bench-result-${process.pid}-${size}.json`);
    const run = spawnSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--size", String(size), "--result-file", resultFile],
      {
        cwd: ROOT,
        stdio: ["ignore", "ignore", "inherit"],
        encoding: "utf8",
        env: { ...process.env, VECTOR_BENCH_BACKEND: BACKEND },
      }
    );
    if (run.status !== 0) {
      results.push({ size, error: `benchmark process exited with status ${run.status}` });
      console.error(`  size ${size} failed with status ${run.status}`);
    } else {
      results.push(JSON.parse(readFileSync(resultFile, "utf8")));
    }
    rmSync(resultFile, { force: true });
  }

  const report = {
    generatedAt: new Date().toISOString(),
    environment: {
      node: process.version,
      platform: `${process.platform} ${process.arch}`,
      cpu: cpus()[0]?.model,
      cpuCount: cpus().length,
      totalMemoryGb: Math.round(totalmem() / 1024 / 1024 / 1024),
      dimension: DIMENSION,
      queries: QUERIES,
      k: K,
      backend: BACKEND,
    },
    results,
  };
  mkdirSync(join(ROOT, "artifacts"), { recursive: true });
  const artifact = join(ROOT, "artifacts/vector-store-benchmark.json");
  writeFileSync(artifact, `${JSON.stringify(report, null, 2)}\n`);

  console.log(
    `\nBackend: ${BACKEND}${BACKEND === "json" ? "" : " (load is a warm reopen; migration import time is in the artifact)"}`
  );
  console.log("\n| items | file | load | search p50 | search p95 | filtered p95 | upsert | 100-item upsert | contended upsert | heap after load | max RSS |");
  console.log("| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const result of results) {
    if (result.error) {
      console.log(`| ${result.size} | error: ${result.error} | | | | | | | | | |`);
      continue;
    }
    console.log(
      `| ${result.size} | ${formatBytes(result.fileBytes)} | ${formatMs(result.loadMs)} | ${formatMs(result.search.p50Ms)} | ${formatMs(result.search.p95Ms)} | ${formatMs(result.filteredSearch.p95Ms)} | ${formatMs(result.upsert.medianMs)} | ${formatMs(result.upsert.batchOf100Ms)} | ${formatMs(result.upsert.contendedMs)} | ${result.memory.heapUsedAfterLoadMb.toFixed(0)} MB | ${result.memory.maxRssMb.toFixed(0)} MB |`
    );
  }
  console.log(`\nFull results: ${artifact}`);
}

const sizeFlag = parseFlag("--size");
const resultFlag = parseFlag("--result-file");

if (sizeFlag !== undefined) {
  if (!resultFlag) {
    console.error("--size requires --result-file");
    process.exit(1);
  }
  await runSize(Number.parseInt(sizeFlag, 10), resultFlag, BACKEND);
} else {
  await runParent();
}
