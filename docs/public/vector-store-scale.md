# Vector Store Scale Limits and Migration Decision

Status: decision record for [issue #79](https://github.com/enerBydev/nix-super-skill/issues/79).
The JSON backend is unchanged; a migration is **not** implemented.

## Context

`VectorStore` (`src/core/vector-store.ts`) keeps every `KnowledgeItem` in memory and
persists the whole index as one `vector-store.json` file. Search is a brute-force
cosine scan in JavaScript. Every mutation takes a cross-process file lock
(`src/core/file-lock.ts`), reloads the file inside the lock, and rewrites it with an
atomic rename. That design is simple and transparent, but both load time and write
cost grow with the full index size.

## Benchmark

The opt-in benchmark is `tests/benchmarks/vector-store-scale.bench.mjs`
(`npm run bench:vector`). It generates deterministic synthetic 768-dimensional
embeddings (6 decimal places), seeds the store by streaming JSON to disk, then
measures:

- file size and constructor (load + parse + validate) time,
- search latency over 30 queries at `k=10` (plus 7 filtered queries),
- single-item upsert (two samples, median reported) and a 100-item batch at the
  smaller sizes,
- upsert while a **separate process** holds the file lock for 300 ms (1k only),
- heap after load and peak RSS (`process.resourceUsage().maxRSS`).

Each size runs in its own Node process so memory figures are not polluted by a
previously loaded index. Reproduce with:

```bash
npm run build
npm run bench:vector
# optional tuning:
VECTOR_BENCH_SIZES=1000,10000,50000 VECTOR_BENCH_QUERIES=30 VECTOR_BENCH_K=10 npm run bench:vector
```

Raw results are written to `artifacts/vector-store-benchmark.json` (git-ignored).

Environment: Node v24.22.3, Linux x64, AMD Ryzen 3 3200G (4 vCPU), 14 GB RAM.
These are single-run numbers on a shared dev machine; the 50k upsert samples
ranged from 19.9 s to 24.0 s, and search p95 includes GC noise.

## Measured results

| items | file | load | search p50 | search p95 | filtered p95 | upsert (median) | 100-item upsert | contended upsert | heap after load | peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 7.1 MB | 115 ms | 5.0 ms | 9.7 ms | 3.2 ms | 227 ms | 234 ms | 676 ms | 36 MB | 191 MB |
| 10,000 | 70.8 MB | 778 ms | 40.2 ms | 55.9 ms | 9.6 ms | 2,410 ms | 2,132 ms | n/a | 168 MB | 672 MB |
| 50,000 | 354.4 MB | 4,997 ms | 303.5 ms | 524.5 ms | 145.7 ms | 24,044 ms | n/a | n/a | 706 MB | 2,091 MB |

Reading the table:

- Size and load scale linearly: ~7.4 KB per 768-d item, ~0.1 ms load per item.
- Search scales linearly as well: p95 grows from 10 ms to 56 ms to 525 ms.
- Writes are the first hard limit. A single upsert rewrites the entire file, so
  it costs 0.23 s at 1k, 2.4 s at 10k and ~20-24 s at 50k. A 100-item batch is
  not meaningfully cheaper than one item: the full-file rewrite dominates.
- Lock contention adds the holder's delay plus up to one retry interval
  (50 ms default): a 300 ms hold turned a ~0.2 s upsert into 0.68 s at 1k.
- Peak RSS at 50k reached 2.1 GB (JSON text, parsed numbers and search
  temporaries), even though the steady-state heap after load was 706 MB.

## Where JSON remains acceptable

Keep the JSON backend while **all** of these hold:

- index at or below ~10,000 items (file ≤ ~100 MB),
- load time budget of ~1 s at startup is acceptable,
- writes are rare (index rebuilds or occasional mining), not per-request,
- a single writer process owns the index most of the time.

At 1k items the store is comfortable for interactive use (p95 search < 10 ms,
upsert ~0.2 s). At 10k it is acceptable for read-mostly use, but every write
already blocks for seconds.

## Migration trigger

Migrate when **any** of the following is observed (the first two are already
crossed at 10k items):

1. `vector-store.json` exceeds **100 MB** or the index exceeds **10,000 items**.
2. A single upsert exceeds **1 s** on the deployment machine (2.4 s measured at 10k).
3. Search p95 exceeds **100 ms** at the target `k` (525 ms measured at 50k).
4. Startup load exceeds **1 s** or peak RSS exceeds **1 GB** (5 s / 2.1 GB at 50k).
5. More than one process writes the index regularly, or writes must not block
   readers for seconds.

## Backend options and tradeoffs

Recommended direction: a **SQLite vector table**, reusing the `node:sqlite`
runtime already used by the graph backend (`src/core/graph-db.ts`), and add
`sqlite-vec` only if search latency becomes the bottleneck.

| Option | Gains | Costs |
| --- | --- | --- |
| SQLite table, embeddings as BLOB, brute-force cosine in JS | Incremental writes, no full-file rewrite, WAL concurrency, lazy load, no new runtime dependency | Search remains O(n) in JS; needs schema/migration and changes to every store consumer |
| SQLite table + [`sqlite-vec`](https://github.com/asg017/sqlite-vec) | Distance computation in C/SIMD with KNN queries; still transactional | Native extension to build/load per platform; `node:sqlite` extension loading must be enabled; less portable than pure JS |
| Dedicated vector DB (e.g. LanceDB, Qdrant) | ANN indexes, filtered search, horizontal scale | Heaviest operational cost; overkill for a local single-user agent index |

A SQLite table removes the write amplification and multi-process blocking first;
`sqlite-vec` addresses search latency. Migrating to either should preserve the
existing `VectorStore` interface so callers do not change.
