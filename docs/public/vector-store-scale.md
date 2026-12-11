# Vector Store Scale Limits and Migration Decision

Status: decision record for [issue #79](https://github.com/enerBydev/nix-super-skill/issues/79).
**Decision (2026-12-10): SQLite is the default vector backend for the next
release.** JSON stays fully supported as an explicit opt-out. The measurements
and reasoning are below; see [Default backend decision](#default-backend-decision)
for the summary.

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
The default is `"sqlite"` (`DEFAULT_VECTOR_BACKEND` in
`src/core/vector-store.ts`); set it to `"json"` to keep the single
`vector-store.json` file. Selecting `"sqlite"`:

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

### Safe fallback to JSON

Because SQLite is now the default, a failed SQLite open does not by itself
refuse to start. `VectorStore` falls back to the JSON index only when all of
these hold:

- an intact `vector-store.json` exists;
- the SQLite file is absent, or is a non-empty regular file whose `items` table
  is provably empty (read-only probe). A zero-byte file is never assumed empty,
  because committed data may live in a sibling `-wal`, so it keeps the strict
  error even when a JSON index exists;
- the failure is not lock contention (another process may be migrating).

The decision is re-checked while holding the migration lock, so it cannot race
a concurrent import, and the fallback is logged as a warning. When the SQLite
database exists and may hold items, or cannot be inspected, the original error
is raised instead: silently preferring JSON would hide data that lives only in
SQLite. The zero-byte and corrupt-database guards keep their strict behavior
when there is no JSON index to fall back to.

### Migration and rollback

The first open with the SQLite backend imports `vector-store.json` and renames
it to `vector-store.json.migrated`. **Rollback is not lossless.** The migrated
file is a snapshot of the index at migration time, not a live mirror: anything
written after the migration lives only in SQLite and is not in that snapshot.
When the SQLite store started empty (there was no JSON index), no `.migrated`
file exists at all, so there is nothing to restore.

To go back to the JSON backend:

1. Stop every process using the data directory.
2. **Back up (copy, do not delete)** `vector-store.sqlite`,
   `vector-store.sqlite-wal`, and `vector-store.sqlite-shm`. The WAL may hold
   committed writes that were not checkpointed yet.
3. **Verify `vector-store.json.migrated` exists.** If it does not, stop: there
   is no snapshot to restore. Keep using SQLite, or export the current index
   from SQLite first.
4. Move the SQLite files aside (keep the backup from step 2).
5. Rename `vector-store.json.migrated` back to `vector-store.json`.
6. Set `knowledgeGraph.vectorBackend: "json"` (or
   `NIX_SUPER_SKILL_VECTOR_BACKEND=json`) before starting again.
7. Writes made after the migration are not restored. If they matter, re-apply
   or re-mine them; the step-2 backup is the only copy left.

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
  this work. A 50k SQLite run on the decision branch measured 30.6 ms per
  upsert, 173.6 ms search p50, 2.4 s warm load, and 1.39 GB peak RSS (the
  one-time import of the 354 MB JSON took 17.6 s).

### Re-measured for this decision (10,000 items, Node v24.22.3)

Three runs per backend through the same benchmark script; ranges, not single
samples:

| backend | load | search p50 | single upsert | 100-item upsert |
| --- | ---: | ---: | ---: | ---: |
| json | 590-618 ms | 33-39 ms | 2,241-5,788 ms | 2,058-3,225 ms |
| sqlite | 453-457 ms | 34-35 ms | 8.4-9.6 ms | 10.9-11.0 ms |

### The real published index (downloaded from the scheduled workflow artifact)

`vector-store.json` as currently published: **2,367 items, 40.6 MB**. Measured
on the decision branch:

| backend | open | single upsert (2 samples) | search |
| --- | ---: | ---: | ---: |
| json | 367 ms | 953 ms / 971 ms | 8.8 ms |
| sqlite | 1,012 ms first open (import) / 107-140 ms warm reopen | 9.4 ms / 1.1 ms | 3.3 ms |

Even at today's size, one JSON upsert blocks for about a second. The index is
rebuilt and grown by the scheduled updater, so it only gets larger.

## Where JSON remains acceptable

JSON is still a supported opt-out. Prefer it while **all** of these hold:

- index at or below ~10,000 items (file ≤ ~100 MB),
- load time budget of ~1 s at startup is acceptable,
- writes are rare (index rebuilds or occasional mining), not per-request,
- a single writer process owns the index most of the time,
- a human-readable single file matters more than write latency (for example
  hand-inspecting or diffing the index).

At 10k items JSON is acceptable for read-mostly use, but every write already
blocks for seconds. Above that, or for any interactive write path, use SQLite.

## Default backend decision

Decision: **switch the default to SQLite for the next release**, keeping
`"json"` as an explicit opt-out.

Evidence for the switch:

1. **Write cost is the deciding factor.** Every JSON mutation rewrites the
   whole index: ~1 s at the real 2,367-item index, ~2.2 s at 10k, ~24 s at 50k.
   SQLite is ~8 ms at 10k and ~31 ms at 50k, because it writes only the changed
   rows. The JSON cost grows with the index; the SQLite cost per item does not.
2. **Memory.** Peak RSS at 50k was 2.1 GB for JSON and 1.39 GB for SQLite.
3. **Load.** SQLite warm load is equal or better (453-457 ms vs 590-618 ms at
   10k), at the cost of a one-time import (1-18 s depending on size).
4. **Migration is reversible.** The JSON source is renamed only after a
   verified commit, so rollback restores the exact pre-migration index.
5. **Multi-process is already the weaker point of JSON.** SQLite uses WAL and
   `busy_timeout` instead of a single file lock, and the multiprocess tests
   cover both.

Costs accepted with the switch:

- **One-time import** on first open (about 1 s at the real index size).
- **`node:sqlite` is not stable on any supported Node line.** Node 22 marks it
  experimental (it prints an `ExperimentalWarning`), and Node 24.22.3 documents
  it as a release candidate (Stability 1.2), so its API may still change. The
  graph backend already uses the same runtime, so this is not a new dependency;
  if a future Node change breaks it, `vectorBackend: "json"` is the escape
  hatch.
- **WAL side files** (`vector-store.sqlite-wal`, `-shm`) appear next to the
  database.

What would change the decision back:

- A `node:sqlite` breaking change on a supported Node line that cannot be
  worked around. Then set `vectorBackend: "json"` (the opt-out exists for
  exactly this) until SQLite is usable again.
- Evidence that the import is unreliable at the real index size. The import is
  transactional and hash-verified, and rollback is documented above, so the
  failure mode is "keeps using JSON", not data loss.
- Deployments that need the single human-readable file can keep JSON; the
  decision does not remove that backend.

Search latency is a separate issue: both backends are O(n) in JS. Revisit
`sqlite-vec` (or another ANN index) only if search p95 becomes the bottleneck.

## Backend options and tradeoffs

| Option | Gains | Costs |
| --- | --- | --- |
| SQLite table, embeddings as BLOB, brute-force cosine in JS (implemented) | Incremental writes, no full-file rewrite, WAL concurrency, no new runtime dependency | Search remains O(n) in JS; one-time JSON import; items still loaded in memory |
| SQLite table + [`sqlite-vec`](https://github.com/asg017/sqlite-vec) | Distance computation in C/SIMD with KNN queries; still transactional | Native extension to build/load per platform; `node:sqlite` extension loading must be enabled; less portable than pure JS |
| Dedicated vector DB (e.g. LanceDB, Qdrant) | ANN indexes, filtered search, horizontal scale | Heaviest operational cost; overkill for a local single-user agent index |
