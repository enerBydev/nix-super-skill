# Knowledge Index Artifacts

## First use and refresh

A fresh install ships with knowledge documents but an empty index. The first
`nix.knowledge.query` call bootstraps it: the packaged `knowledge/` documents are
chunked, and a bounded slice of the chunks that match the question (at most 12 by
default) is embedded and written to the vector store and graph database. Later
questions index their own matching chunks, so the index grows with use while
every call stays bounded. The bootstrap is idempotent (already-indexed chunk ids
are skipped, and a marker in the data directory records the packaged content
fingerprint), runs under a cross-process file lock, and is bounded by file,
size, and chunk limits. The time budget is enforced between embedding batches,
so a slow model can finish the batch it is in but not run far past the budget.
It runs inside the knowledge tool call only, never at server startup, so other
tools are unaffected.

If the embedding model cannot run (offline with no cached model), the same
documents are indexed without embeddings and queries use keyword search. Such a
result reports `mode: "lexical"` and `degradedReason: "embedding_unavailable"`;
it is never reported as hybrid. Once the model is available, the next query in
that process upgrades the index, or run the CLI explicitly:

```bash
nix-super-skill knowledge --status   # current vector items, graph nodes/edges, data directory
nix-super-skill knowledge            # bootstrap if needed, showing counts before and after
nix-super-skill knowledge --force    # rebuild even if the marker matches
```

The `knowledge` command indexes only the packaged knowledge and needs no
network (the embedding model may need to be fetched once). Synced documentation,
wiki pages, and mined sources are indexed separately by
`nix-super-skill update --job embedding-rebuild` into the same stores.

## Published index artifact

The **Knowledge Index Updaters** workflow downloads NixOS documentation and wiki pages, creates chunks and 768-dimensional embeddings, and publishes `nix-knowledge-index` containing `vector-store.json`.

## Download locally

Install and authenticate GitHub CLI, then run:

```bash
RUN_ID=$(gh run list --workflow "Knowledge Index Updaters" --status success --limit 1 --json databaseId --jq '.[0].databaseId')
mkdir -p ~/.cache/nix-super-skill
gh run download "$RUN_ID" \
  --repo enerBydev/nix-super-skill \
  --name nix-knowledge-index \
  --dir ~/.cache/nix-super-skill
```

The file must be located at:

```text
~/.cache/nix-super-skill/vector-store.json
```

`VectorStore` reads this file at startup when `knowledgeGraph.dataDir` is set to `~/.cache/nix-super-skill`. With the default `knowledgeGraph.vectorBackend: "sqlite"`, the first open imports an existing `vector-store.json` in one verified transaction and renames it to `vector-store.json.migrated`; after that the index lives in `vector-store.sqlite`. The published artifact stays JSON, so downloading it as above works for both backends. With `knowledgeGraph.vectorBackend: "json"` the file is used directly, with writes through a temporary file and atomic rename so updates do not expose a partially written index.

**Re-downloading does not update a populated SQLite index.** Once `vector-store.sqlite` exists, the JSON file is ignored with a warning: SQLite is authoritative. To replace the index with a freshly downloaded artifact, first remove the SQLite files while no process is running:

```bash
# Stop every nix-super-skill process first.
rm -f ~/.cache/nix-super-skill/vector-store.sqlite \
      ~/.cache/nix-super-skill/vector-store.sqlite-wal \
      ~/.cache/nix-super-skill/vector-store.sqlite-shm
# Re-download the artifact into ~/.cache/nix-super-skill, then start again:
# the next open imports it.
```

Alternatively use the rollback flow below and keep `vectorBackend: "json"`.

Rollback is **not lossless**: `vector-store.json.migrated` is the index as it was at migration time, and any write since then exists only in SQLite. To roll back, stop the processes, back up (copy) the `vector-store.sqlite*` files including the `-wal`, verify `vector-store.json.migrated` exists (it does not when the SQLite store started empty), move the SQLite files aside, rename the migrated file back, and set `vectorBackend: "json"`. Post-migration writes are not restored. See [vector store scale limits](./vector-store-scale.md) for the tradeoffs and the full procedure.

## Manual update

To regenerate the index on GitHub:

```bash
gh workflow run scheduled-updaters.yml --repo enerBydev/nix-super-skill
RUN_ID=$(gh run list --workflow "Knowledge Index Updaters" --limit 1 --json databaseId --jq '.[0].databaseId')
gh run watch "$RUN_ID" --repo enerBydev/nix-super-skill --exit-status
```

The workflow fails if documentation/wiki fetching returns no pages, if embeddings cannot be generated, or if the persistent index is empty. Nixpkgs and GitHub mining are not part of this published index. A separate `mine-sources` job in the same workflow runs bounded GitHub mining when `MINING_GITHUB_REPOSITORIES` is configured, and bounded nixpkgs mining when `MINING_NIXPKGS_ENABLED` is `true` (either source can run alone; the job fails fast if neither is configured). With the nixpkgs gate on, the job installs upstream Nix, resolves the nixpkgs channel branch to an immutable commit SHA, and runs a bounded `nix search --json` over `github:NixOS/nixpkgs/<revision>`; the resolved revision is recorded in document provenance and the job summary. The job uploads a two-day `mining-cache` artifact containing documents and source-sync state (never the token) and fails when a source is empty, failed, or partial. Mining output is not embedded or published: downloading the artifact and rebuilding the index from it remain manual.
