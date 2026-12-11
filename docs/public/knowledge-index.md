# Knowledge Index Artifacts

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
