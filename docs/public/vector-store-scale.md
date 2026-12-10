# Vector Store Scale Limits and Migration Decision

Status: decision record for [issue #79](https://github.com/enerBydev/nix-super-skill/issues/79).
The SQLite backend is now implemented and selectable; the JSON backend remains
the default.

## Context

`VectorStore` (`src/core/vector-store.ts`) keeps every `KnowledgeItem` in memory and
persists the index as one file. Search is a brute-force cosine scan in JavaScript.
The historical JSON backend writes the whole index to `vector-store.json`: every
mutation takes a cross-process file lock (`src/core/file-lock.ts`), reloads the file
inside the lock, and rewrites it with an atomic rename. Stale-lock recovery is
ownership-safe: takeover is serialized by a `.claim` file and the lock's
identity (inode/size/mtime/token) is re-checked immediately before it is
unlinked, so a waiter can never delete a lock that was recreated after
inspection. Both load time and write cost grow with the full index size.

The SQLite backend stores the index in `vector-store.sqlite` using the `node:sqlite`
runtime already used by the graph backend (`src/core/graph-db.ts`). Each item is a
row (`id`, `document` JSON without the embedding, `embedding` BLOB of little-endian
float64 values, `updated_at`). Writes are incremental transactions protected by WAL
plus `busy_timeout`; the file lock is not used. Search still loads the items into
memory and scans them in JS, so the two backends return identical results.

## Backend selection

`knowledgeGraph.vectorBackend` (or `NIX_SUPER_SKILL_VECTOR_BACKEND`, or
`VectorStoreConfig.backend` for direct callers) accepts `"json"` or `"sqlite"`.
The default is `"json"` so existing deployments keep their current behavior and
file. Selecting `"sqlite"`:

- creates `vector-store.sqlite` in `knowledgeGraph.dataDir`;
- imports an existing `vector-store.json` on first open under a dedicated
  cross-process lock (`vector-store.migration.lock`), in one `BEGIN IMMEDIATE`
  transaction whose row count and per-item content hashes are verified against
  the JSON source before commit; the JSON file is renamed to
  `vector-store.json.migrated` only after that verified commit. Concurrent
  openers wait for the lock and then find the index already imported, so no
  opener can fail with a `UNIQUE` constraint violation or leave a partial index;
- refuses to start, with an explicit error, on a corrupt JSON file, an
  incompatible JSON version or dimension, a non-finite stored embedding, a
  corrupt SQLite file, a different stored dimension, or a newer schema version;
- refuses to start when `vector-store.sqlite` exists but is zero bytes, instead
  of letting SQLite silently reinitialize it empty (which would discard data
  that may still live in a `-wal` file). Delete the file to start fresh, or set
  `VectorStoreConfig.allowEmptyDatabase` to confirm. `GraphDB` applies the same
  zero-byte guard to `graph.sqlite` (`GraphDBConfig.allowEmptyDatabase`).

If the SQLite store already has items, an existing JSON file is ignored with a
warning: SQLite is authoritative once it is populated.

## Benchmark

The opt-in benchmark is `tests/benchmarks/vector-store-scale.bench.mjs`
(`npm run bench:vector`). It generates deterministic synthetic 768-dimensional
embeddings (6 decimal places), seeds the store by streaming JSON to disk, then
measures:

- file size and constructor (load + parse + validate) time,
- search latency over 30 queries at `k=10` (plus 7 filtered queries),
- single-item upsert (two samples, median reported) and a 100-item batch at the
  smaller sizes,
- upsert while a **separate process** holds the file lock for 300 ms (JSON, 1k only),
- heap after load and peak RSS (`process.resourceUsage().maxRSS`).

Each size runs in its own Node process so memory figures are not polluted by a
previously loaded index. With `VECTOR_BENCH_BACKEND=sqlite` the seeded JSON index is
imported on the first open (reported as `migrationMs` in the artifact), then closed
and reopened, so the `load` column is a warm reopen and not the one-time migration.
Reproduce with:

```bash
npm run build
npm run bench:vector
VECTOR_BENCH_BACKEND=sqlite npm run bench:vector
# optional tuning:
VECTOR_BENCH_SIZES=1000,10000,50000 VECTOR_BENCH_QUERIES=30 VECTOR_BENCH_K=10 npm run bench:vector
```

Raw results are written to `artifacts/vector-store-benchmark.json` (git-ignored).

Environment: Node v24.22.3, Linux x64, AMD Ryzen 3 3200G (4 vCPU), 14 GB RAM.
Single-run numbers on a shared dev machine; treat them as orders of magnitude.

## Measured results

Historical JSON numbers (from the original 50k run):

| items | file | load | search p50 | search p95 | filtered p95 | upsert (median) | 100-item upsert | contended upsert | heap after load | peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 7.1 MB | 115 ms | 5.0 ms | 9.7 ms | 3.2 ms | 227 ms | 234 ms | 676 ms | 36 MB | 191 MB |
| 10,000 | 70.8 MB | 778 ms | 40.2 ms | 55.9 ms | 9.6 ms | 2,410 ms | 2,132 ms | n/a | 168 MB | 672 MB |
| 50,000 | 354.4 MB | 4,997 ms | 303.5 ms | 524.5 ms | 145.7 ms | 24,044 ms | n/a | n/a | 706 MB | 2,091 MB |

Same-machine comparison through the current benchmark script
(`VECTOR_BENCH_QUERIES=10`, 1,000 and 10,000 items, this branch):

| backend | items | load | search p50 | search p95 | upsert (median) | 100-item upsert | migration (one-time) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| json | 1,000 | 67 ms | 3.9 ms | 8.5 ms | 169 ms | 161 ms | n/a |
| sqlite | 1,000 | 60 ms | 3.5 ms | 4.8 ms | 3.5 ms | 4.3 ms | 1,138 ms |
| json | 10,000 | 511 ms | 32.7 ms | 35.5 ms | 2,175 ms | 1,597 ms | n/a |
| sqlite | 10,000 | 441 ms | 33.9 ms | 35.6 ms | 8.3 ms | 9.6 ms | 3,115 ms |

Reading the tables:

- Search is unchanged by design: both backends scan the same in-memory items.
- Writes are the reason to migrate. A single upsert at 10k items drops from
  ~2.2 s to ~8 ms (~260x), and a 100-item batch from ~1.6 s to ~10 ms, because
  SQLite no longer rewrites the whole index.
- Warm load and peak RSS at 10k are slightly better with SQLite (441 ms / 490 MB
  vs 511 ms / 573 MB), because rows are decoded only once.
- The one-time JSON import costs 1-3 s at these sizes; it happens once per
  deployment and the JSON file is preserved afterwards.
- The original 50k JSON figures (24 s upsert, 2.1 GB RSS) were the trigger for
  this work; a 50k SQLite run was not repeated in this bounded measurement.

## Where JSON remains acceptable

Keep the JSON backend (the default) while **all** of these hold:

- index at or below ~10,000 items (file ≤ ~100 MB),
- load time budget of ~1 s at startup is acceptable,
- writes are rare (index rebuilds or occasional mining), not per-request,
- a single writer process owns the index most of the time.

At 1k items the store is comfortable for interactive use. At 10k it is acceptable
for read-mostly use, but every write already blocks for seconds.

## Migration trigger

Select the SQLite backend when **any** of the following is observed:

1. `vector-store.json` exceeds **100 MB** or the index exceeds **10,000 items**.
2. A single upsert exceeds **1 s** on the deployment machine (2.4 s measured at 10k).
3. Search p95 exceeds **100 ms** at the target `k` (525 ms measured at 50k).
4. Startup load exceeds **1 s** or peak RSS exceeds **1 GB** (5 s / 2.1 GB at 50k).
5. More than one process writes the index regularly, or writes must not block
   readers for seconds.

Search latency is a separate issue: both backends are O(n) in JS. Revisit
`sqlite-vec` (or another ANN index) only if search p95 becomes the bottleneck.

## Backend options and tradeoffs

| Option | Gains | Costs |
| --- | --- | --- |
| SQLite table, embeddings as BLOB, brute-force cosine in JS (implemented) | Incremental writes, no full-file rewrite, WAL concurrency, no new runtime dependency | Search remains O(n) in JS; one-time JSON import; items still loaded in memory |
| SQLite table + [`sqlite-vec`](https://github.com/asg017/sqlite-vec) | Distance computation in C/SIMD with KNN queries; still transactional | Native extension to build/load per platform; `node:sqlite` extension loading must be enabled; less portable than pure JS |
| Dedicated vector DB (e.g. LanceDB, Qdrant) | ANN indexes, filtered search, horizontal scale | Heaviest operational cost; overkill for a local single-user agent index |
