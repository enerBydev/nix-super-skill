# Agent Usage Contract

This manifest is an inventory, not an argument schema. Use MCP `tools/list` for live descriptions and JSON schemas before constructing a tool call.

## Safety

- Start read-only: `nix.eval`, `nix.search`, `nix.option`, `nix.flake.show`, `nix.flake.check`, `nix.pipeline.list`.
- Every tool has an explicit classification (`read-only`, `mutating`, `high-risk`) exposed as MCP annotations (`readOnlyHint`, `destructiveHint`) and enforced by REST access modes. `destructiveHint` is only false for read-only tools. Mutating operations (`nix.nixos.*`, `nix.hm.switch`, `nix.devenv.up`, `nix.build`, `nix.run`, `nix.develop`) require explicit user intent and a concrete target configuration. Never run them speculatively or against an unspecified host.
- `nix.pipeline.run` is itself `high-risk`: it runs whatever tools the pipeline names, so its own classification cannot be finer than its worst step. Over REST it is admin-only, and access is enforced per tool call, not per pipeline step. Use `dryRun: true` to inspect a pipeline before running it.
- `nix.nixos.rebuild` requires an explicit `flake` or `config` target for `switch`, `boot` and `test`; implicit activation is rejected. `nix.hm.switch` likewise requires `flake` or `config`.
- `nix.option` and `nix.nixos.option` prefer the standalone `nixos-option` executable and fall back to a local nixpkgs evaluation when it is not installed. Read `metadata.backend` (`nixos-option` or `nixpkgs-eval`) and `metadata.degraded`: fallback data comes from an empty NixOS configuration, so it may differ from a host-specific configuration. The selective display flags (`showType`, `showDescription`, `showDefault`, `showExample`) default to `false`; setting any to `true` is rejected because `nixos-option` always prints full details.
- Generated projects and files are written under the requested `projectDir`/`outputDir`. Module and file names are validated so the resolved path stays inside that directory. Read the artifact back and validate it instead of trusting the tool's success flag.
- `nix.direnv.generate` writes `.envrc` only with `write: true` (an existing file needs `force` and is kept as `.envrc.bak`) and never runs `direnv allow`: allowing executes the file, so it is a user trust decision. `nix.direnv.status` is read-only and never executes `.envrc`; when direnv is missing it returns `installed: false` with a hint instead of an error.
- `nix.direnvExec` (default `false`) runs Nix commands through `direnv exec <dir>` only when the command cwd has an `.envrc`; enabling it requires direnv on `PATH`.
- `new-project` resolves its target directory once and uses that same path in every step (the `projectDir` output is the actual directory). Pass an absolute `projectDir` for an explicit target; a bare `projectName` is created in a fresh directory under the OS temp directory, never in `$HOME`. An absolute `projectName` is rejected unless `allowAbsoluteProjectName: true` is set (legacy behavior), `projectDir` must be absolute, and any `..` path segment is rejected.
- Pipeline parameters that land in Nix source are encoded as Nix values (`{{#nix name}}`), never pasted raw; values are escaped as string literals and arrays/objects are encoded structurally. Filesystem paths use `{{#nix-path name}}`, which emits a Nix path (absolute paths stay absolute, relative paths stay relative to the working directory) so `import` accepts them. `nix.eval`'s `file` parameter is an argv path, not Nix source, so it accepts plain `{{path}}`. A pipeline that interpolates a raw parameter into a `nix.eval` expression is rejected at load time.
- `nix.knowledge.graph` uses the embedded SQLite graph backend with bounded traversal. Knowledge queries use reciprocal rank fusion when graph candidates contribute; otherwise they report `mode: "vector"` with a `degradedReason`. Do not present vector-only results as hybrid. The first `nix.knowledge.query` bootstraps the packaged knowledge index (idempotent, bounded, locked); when the embedding model is unavailable it returns `mode: "lexical"` with `degradedReason: "embedding_unavailable"` instead of failing.
- `nix.knowledge.example` returns only mined code examples with an explicit `EXAMPLE_OF` edge to the requested package. An empty result means no example declared that package; do not substitute an unrelated example or claim a link that metadata does not contain.

## Pipelines

Run `nix.pipeline.list` for the live names. Always start with `dryRun: true`.

`nix.pipeline.run` takes exactly three fields:

```json
{ "pipeline": "<name>", "params": { }, "dryRun": false }
```

- `pipeline` (required): a name returned by `nix.pipeline.list`.
- `params` (required): the pipeline parameters, nested inside this object. Pass `{}` when the pipeline has none. Do not put parameters at the top level next to `pipeline`, and do not put `dryRun` inside `params` (it is rejected as an unknown parameter).
- `dryRun` (optional, default `false`).

```json
{ "pipeline": "new-project", "params": { "language": "nodejs", "projectName": "demo" }, "dryRun": true }
```

A **dry run** is a plan, not an execution: the top-level result and every step carry `dryRun: true`, and no tool is called. A planned step has `tookMs: 0` and empty `outputs`; a step that cannot be planned has `success: false` with an `error` (for example a reference to an output that does not exist yet). Nothing is written, built, or switched either way. A **real run** (`dryRun` false or omitted) executes the steps, records each step's real `success`, `output`, `error`, and `tookMs`, stops at the first failure with `Step <id> failed: <error>`, and fills `outputs`. A passing dry run does not prove the steps will succeed.

| Pipeline | Required parameters | Optional parameters |
|----------|---------------------|---------------------|
| `new-project` | `language` (`rust`, `python`, `nodejs`, `go`, `haskell`), `projectName` | `projectDir`, `allowAbsoluteProjectName` (default `false`), `framework`, `template`, `useNixosModule` |
| `migrate-shell` | `shellPath`, `targetDir` | `template` |
| `debug-build` | `buildPath`, `errorLog` | — |
| `optimize-closure` | `flakePath` | `targetSize` |
| `ci-pipeline` | `projectName`, `language` | `systems` |
| `update-flake` | `flakePath` | `inputs` |
| `generate-module` | `moduleType` (`nixos`, `home-manager`), `moduleName`, `outputDir` | — |

Parameter validation reports **all** errors in one response, for example `Missing required parameter: projectName; Unknown parameters: project, unknown; Parameter language must be one of: rust, python, nodejs, go, haskell`. Correct every reported value and retry.

## MCP startup, timeouts and fallback

- `nix.eval` accepts `timeoutMs` (integer, 1000-3600000; default `nix.maxBuildTime`, 300000 ms). Raise it for long NixOS evaluations and raise the MCP client request timeout to at least the same value; the expiry error names the parameter.
- Cold `npx` resolution can exceed a 60 s client timeout. Prefer `npm install -g nix-super-skill && nix-super-skill install`, a pinned `npx -y nix-super-skill@<version> mcp`, or `node <cli.js> mcp`. Stale entries live in `~/.npm/_npx` and can be removed.
- When the MCP tools are unavailable, do not guess Nix results: read the packaged knowledge documents, use the `nix` CLI only for the operation at hand (and say why), and report the MCP failure (path, mode, error) instead of silently degrading.

## Errors and recovery

- A parameter error means nothing executed; correct every reported value and retry. More than one validation round may be needed.
- `NIX_NOT_FOUND` means the Nix binary is unavailable; do not fake a result.
- A timeout is not success; inspect whether an artifact was partially written before retrying.
- If the MCP server disconnects, restart the client/server and re-list tools before calling them.
- Never retry a mutating operation blindly after an ambiguous failure.
- Pipeline results carry `metadata` with completed `steps` when a step fails; read it to see what already ran.

## Host integration

- Generic MCP stdio is validated end-to-end with the official SDK client (`tools/list` and `tools/call`).
- OpenCode MCP tools have been executed by a real agent. `opencode debug config` resolves a project server; `opencode mcp list` is not authoritative (it has shown `connected`, `pending`, `failed`, and `No MCP servers configured` for the same project configuration depending on run and mode).
- Codex is validated for discovery, MCP, and tools: `codex mcp list` discovers the stdio server, and the deterministic check drives `codex app-server` JSON-RPC to connect and call tools (`nix.pipeline.list`, and `nix.eval` when Nix is available). Codex instruction loading is not tested (no `AGENTS.md` is shipped).
- Claude Code project registration is validated, but an untrusted directory leaves the server at `Pending approval`, so MCP health and tool execution remain unverified.
- Gemini: `agy` (the current Gemini agent CLI) reads MCP servers from `~/.gemini/config/mcp_config.json`; `agy mcp list` (no OAuth needed) listed the installed `nix-super-skill` registration, and the legacy `@google/gemini-cli` reads `settings.json`, so both files are written. MCP connection, tools, skill discovery and `GEMINI.md` loading remain unverified without an authenticated session. Gemini activates skills by model decision (`activate_skill` plus user confirmation), not a plugin hook, and host-specific hooks/slash commands are not verified. Do not claim universal native support.
- In a repository checkout (not an installed package), run `npm run check:hosts` for the deterministic checks (no LLM calls); see the host support and execution matrix in the repository documentation for per-layer status.

## Knowledge updating and mining

- The packaged knowledge index bootstraps on first query. Rebuild it explicitly with `nix-super-skill knowledge` (`--status` to inspect, `--force` to rebuild); no network is required beyond fetching the embedding model once.
- Mining is not an MCP tool. It runs through the `nix-super-skill update` CLI (opt-in `updater.mining` configuration) or the repository's GitHub Actions workflow.
- The scheduled workflow's `mine-sources` job runs bounded GitHub mining when `MINING_GITHUB_REPOSITORIES` is configured and bounded nixpkgs mining when `MINING_NIXPKGS_ENABLED` is `true`; it fails fast if neither is configured. It publishes no package or index but retains a two-day `mining-cache` artifact (documents and source-sync state only, never the token), and fails on empty or partial evidence.
- The same job also mines bounded nixpkgs package metadata when `MINING_NIXPKGS_ENABLED` is `true`: it installs upstream Nix, resolves the channel branch to an immutable commit, searches `github:NixOS/nixpkgs/<revision>` with a bounded query/limit/timeout, and records the revision in document provenance.
- The `rebuild-embeddings` job detects the `mining-cache` artifact for the current run with `gh api` and, only when it exists, downloads it with a SHA-pinned action and merges it into the cache before `EmbeddingRebuild`. Without the artifact it logs a notice and indexes documentation/wiki only; an artifact that is present but corrupt or cannot be downloaded fails the job. The job summary lists mined documents and chunks included. Running custom mining jobs locally (`nix-super-skill update --job ...`) remains manual.

## Configuration

Runtime defaults are defined by the configuration schema in `src/core/config.ts` and summarized in the package README. `skill.yaml` is skill metadata, not the runtime default source. Configuration can be provided through `~/.config/nix-super-skill/config.yaml` or documented environment variables.
