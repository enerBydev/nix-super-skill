# Nix Super Skill

> **Active Nix knowledge pipeline for AI agents** — OpenCode, Claude Code, Codex, and any MCP-compatible client.

[![npm version](https://img.shields.io/npm/v/nix-super-skill.svg)](https://www.npmjs.com/package/nix-super-skill)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![OpenCode Skill](https://img.shields.io/badge/OpenCode-Skill-blue.svg)](https://opencode.ai)

[Public documentation index](./docs/public/README.md) · Internal engineering docs: private [`nix-super-skill-docs`](https://github.com/enerBydev/nix-super-skill-docs) submodule at `docs/internal`

## Features

- **Nix Operations**: `eval`, `build`, `run`, `develop`, `search`, `option`, `doctor` with timeouts; the Nix build sandbox is not a general execution security boundary
- **Flakes Management**: `init`, `show`, `check`, `update`, `template` from packaged or remote templates
- **Devenv Integration**: `up`, `shell`, `generate`, `validate`, `export` to CI
- **Knowledge Search (MVP)**: Vector search persisted as SQLite (default) or JSON, plus an embedded SQLite graph backend with bounded traversal
- **Pipelines**: Seven validated YAML workflows with typed parameters, dependency checks, and interpolation
- **Multi-Agent**: OpenCode tools and MCP integration modules; see the implementation status below
- **Knowledge Updaters**: Documentation/wiki sync, embedding rebuild, and opt-in bounded nixpkgs/GitHub source mining through the updater scheduler and `update` CLI (controlled by `updater.mining`); the scheduled GitHub workflow job is separately gated by `MINING_ENABLED` (and nixpkgs mining by `MINING_NIXPKGS_ENABLED`), retains a short-lived cache artifact, and the rebuild job merges that artifact into the published knowledge index when it exists
- **Observability**: OpenTelemetry traces, Prometheus metrics, structured JSON logs, health endpoint

## Implementation Status

| Capability | Status |
|------------|--------|
| Nix eval/build/run/search and diagnostics | Implemented; integration tests run when Nix is available |
| Flake and devenv tools | Implemented, with external CLI requirements |
| Vector knowledge search | MVP with SQLite (default) or JSON persistence, cross-process safety, and restart recovery |
| Graph traversal | Implemented on embedded SQLite (`node:sqlite`); the npm `kuzu` package is deprecated |
| Hybrid graph+vector ranking | Implemented with reciprocal rank fusion and explicit vector fallback |
| YAML pipelines | Seven files loaded, validated, packaged, and exercised with mock tools |
| Programmatic fallback pipelines | `new-project`, `migrate-shell`, `debug-build` for legacy callers |
| Documentation/wiki index updater | Scheduled workflow publishes `vector-store.json` as an artifact |
| nixpkgs/GitHub source mining | Bounded miners wired into the updater scheduler and `update` CLI when `updater.mining` is configured; legacy prototype jobs were removed. The scheduled GitHub workflow job is separately opt-in via `MINING_ENABLED`, mines nixpkgs metadata only when `MINING_NIXPKGS_ENABLED` is also `true` (installing upstream Nix at a pinned immutable revision), and retains a two-day `mining-cache` artifact; the rebuild job indexes that artifact when it exists and always still publishes the docs/wiki index |
| npm package and CLI | ESM package, exports, CLI, and clean-tarball smoke test in CI |
| REST API | Loopback by default; bearer token required for non-loopback hosts |
| Production readiness | Not claimed; broader source coverage and scale evaluation are pending |

## Quick Start

### Install with the CLI

`nix-super-skill install` copies the skill files to the host's discovery
location and registers the MCP server in the host's own configuration file. It
merges into existing configuration instead of replacing it, backs up any file
it modifies (`<file>.bak`), and is idempotent: a second run reports
`unchanged`.

```bash
# OpenCode, global (~/.config/opencode), the default
npx -y nix-super-skill install

# Choose the host and scope
npx -y nix-super-skill install --host claude --project
npx -y nix-super-skill install --host codex
npx -y nix-super-skill install --host gemini

# Preview without writing anything
npx -y nix-super-skill install --dry-run
```

| Option | Values | Default |
|--------|--------|---------|
| `--host` | `opencode`, `claude`, `codex`, `gemini` | `opencode` |
| `--global` / `--project` | Install scope | `--global` |
| `--dry-run` | Print the planned changes, write nothing | off |
| `--force` | Overwrite skill files that differ from the packaged ones | off |
| `--no-plugin` | Skip the OpenCode activation plugin; MCP is still registered | off |
| `--claude-hook` | Also register the Claude Code `UserPromptSubmit` hook (requires `--host claude`) | off |

What each host gets:

| Host | Skill files | MCP registration | Activation plugin | Extras | Instruction block |
|------|-------------|------------------|-------------------|--------|-------------------|
| OpenCode | `~/.config/opencode/skills/nix-super-skill/` (global) or `.opencode/skills/nix-super-skill/` (project) | `mcp.servers.nix-super-skill` in `opencode.json`/`opencode.jsonc` | `~/.config/opencode/plugins/nix-super-skill/` (global) or `.opencode/plugins/nix-super-skill/` (project); skip with `--no-plugin` | - | managed block in `~/.config/opencode/AGENTS.md` or `./AGENTS.md` |
| Claude Code | `~/.claude/skills/nix-super-skill/` or `.claude/skills/nix-super-skill/` | `mcpServers.nix-super-skill` in `~/.claude.json` (global) or `.mcp.json` (project) | - | command files `commands/nix-*.md`; opt-in `UserPromptSubmit` hook in `settings.json` with `--claude-hook` | managed block in `~/.claude/CLAUDE.md` or `./CLAUDE.md` |
| Codex | `~/.codex/skills/nix-super-skill/` or `.codex/skills/nix-super-skill/` | `[mcp_servers.nix-super-skill]` in `config.toml` | - | - | managed block in `~/.codex/AGENTS.md` or `./AGENTS.md` |
| Gemini | `~/.gemini/skills/nix-super-skill/` or `.gemini/skills/nix-super-skill/` | `mcpServers.nix-super-skill` in `~/.gemini/config/mcp_config.json` (agy, the current CLI) and `~/.gemini/settings.json` (legacy gemini-cli, which honors `GEMINI_CLI_HOME`); the same pair under `.gemini/` for `--project` | - (activation is model-decided via `activate_skill`, not a plugin hook) | - | managed block in `~/.gemini/GEMINI.md` or `./GEMINI.md` |

The OpenCode plugin is copied from the same package as the CLI (version-locked,
no npm resolution at host startup) into the `plugins/` directory that OpenCode
V2 scans, so its auto-attach hook loads without a `plugins` config entry. The
managed instruction block (host-specific `<!-- nix-super-skill:begin:<host> -->`
markers; Codex keeps the original un-suffixed markers) tells the agent to
prefer the Nix tools over the `nix` CLI. Both are idempotent, and a
pre-existing `AGENTS.md`/`CLAUDE.md` keeps its unrelated content.

For Claude Code the installer also writes real command files
(`<config>/commands/nix-*.md`, e.g. `/nix-eval`, `/nix-flake-init`) generated
from the slash-command catalog, and with `--claude-hook` a
`UserPromptSubmit` hook in `settings.json` that injects the Nix protocol only
for Nix-related prompts. Command files are marked as managed: an unrelated
file with the same name is never overwritten. The hook is off by default.
Precedence for `claude-hook`: an explicit `--always` flag wins, then
`NIX_SUPER_SKILL_CLAUDE_HOOK` (`never` = off, `always` = on), then Nix intent
detection. Claude Code
reports the MCP server as `Pending approval` until the directory is trusted,
so the tools are not usable before that. The exact callable tool spelling
(`mcp__nix-super-skill__nix.eval` vs `mcp__nix-super-skill__nix_eval`) is
unverified, so `allowed-tools` uses the `mcp__nix-super-skill__nix*` glob and
the installed text tells the agent to use the name shown by `/mcp`.

Global directories honor the host environment: `XDG_CONFIG_HOME` for OpenCode
(default `~/.config`), `CLAUDE_CONFIG_DIR` for Claude Code (default
`~/.claude`), `CODEX_HOME` for Codex (default `~/.codex`) and
`GEMINI_CLI_HOME` for the legacy Gemini CLI (its config dir is
`$GEMINI_CLI_HOME/.gemini`, default `~/.gemini`, matching `paths.ts`/`storage.ts`).
`agy` 1.6.1 was observed to read `~/.gemini` even when `GEMINI_CLI_HOME` is
set, so the installer writes agy's `config/mcp_config.json` under `~/.gemini`
and only the legacy `settings.json` (and the other legacy files) follow
`GEMINI_CLI_HOME`. The install
API also exposes `geminiConfigDir`, which moves every Gemini file (the
`.gemini` directory itself, not its parent).

The registered server launches this CLI with `node <absolute path to cli.js> mcp`;
no npx or network lookup happens at MCP startup. OpenCode and Codex are verified
(deterministic host checks resolve the generated configuration and connect),
and a deterministic OpenCode activation proof runs in CI: the installed plugin
must attach the skill id and its expanded body to a Nix prompt, leave a control
prompt untouched, and show the MCP server connected in `GET /api/mcp` - all
with `resume: false`, so no model call and no credentials are needed. In CI it
runs in strict mode (a missing build or OpenCode CLI fails instead of
skipping) inside a 25-minute job timeout. Claude Code starts registered servers
only in a trusted directory; a deterministic Claude Code host proof runs in CI
too: it installs into an isolated `HOME`/`CLAUDE_CONFIG_DIR`, pre-seeds that
trust in the isolated config (never the real `~/.claude.json`), raises
`MCP_TIMEOUT` and observes the host spawn the server and report `Connected`,
with no credentials and no model call, inside a 20-minute job timeout. The
default 30 s health check can still expire on a saturated machine: the server
now answers the handshake before building the skill context (#184), but loading
the MCP SDK modules is I/O bound (the pre-#184 measurement was 36-52 s under
load), and its tools were not exercised. For Gemini, `agy` (Google
Antigravity, the current Gemini agent CLI) was observed to read the installed
MCP registration from `~/.gemini/config/mcp_config.json` with `agy mcp list`
in an isolated `HOME`; `agy mcp list` needs no OAuth. Connecting to the
server, tool listing, skill discovery and `GEMINI.md` loading still need an
authenticated session and remain unverified, and skill activation is
model-decided (`activate_skill` plus user confirmation), not a deterministic
plugin hook. The legacy `@google/gemini-cli` 0.74.1 still reads the
`settings.json` entry, so the installer writes both files. See the
[host support and execution matrix](./docs/public/host-support.md).

Then in OpenCode (the canonical MCP names are `nix.*`; OpenCode prefixes the
server, so direct tool names are `nix-super-skill_nix_*`, and Code Mode uses
`tools["nix-super-skill"].nix_*` - see the
[host support matrix](./docs/public/host-support.md) and the host-name table in
`SKILL.md`):
```
> Use nix-super-skill_nix_flake_init to create a Rust project with devenv
> Use nix-super-skill_nix_devenv_up to start the dev environment
> Use nix-super-skill_nix_knowledge_query to ask "how to configure postgresql in nixos"
```

### Manual registration

If you prefer to register the server yourself, each host also accepts a plain
MCP entry:

```bash
opencode mcp add nix-super-skill -- npx -y nix-super-skill mcp
claude mcp add --scope project nix-super-skill -- npx -y nix-super-skill mcp
```

```toml
# ~/.codex/config.toml (Codex does not use the JSON mcpServers format)
[mcp_servers.nix-super-skill]
command = "npx"
args = ["-y", "nix-super-skill", "mcp"]
```

Verify discovery with `codex mcp list`.

Claude Code must trust the working directory before it health-checks the server. `install --host claude` writes the command files (`/nix-eval`, `/nix-flake-init`, ...) and `--claude-hook` adds the optional prompt hook; loading them in the host was not exercised because it needs a trusted directory and a model turn.

### Standalone MCP Server

```bash
npx nix-super-skill mcp
```

### MCP startup, timeouts, and npx caches

The MCP server answers the `initialize` handshake before it builds the skill
context (knowledge stores, pipeline definitions and the 32 tools); logging is
initialized eagerly (it is cheap) and the context is built on the first
`tools/list` or `tools/call` (#184). On the loaded
development host (4 cores) the initialize median roughly halved in paired runs:
5.6 s -> 2.3 s under load ~13, and 2.5 s -> 1.0 s in a later session as the
load varied (5 runs of each build, alternating; within-session spread up to
~1.3 s). What remains is loading the MCP SDK
module graph - I/O bound, and not removable without replacing the server
implementation. `npm run bench:mcp-startup` reproduces it (`--tools` also
measures the first `tools/list`).

The server starts quickly once its modules are cached, but a **cold `npx`
resolution can exceed a 60 s MCP client timeout**: measured on one machine,
72 s with an empty npm cache versus 3.5 s warm (#189). Prefer a stable install
over resolving the package at every MCP start:

```bash
npm install -g nix-super-skill && nix-super-skill install
```

Or pin the version in the client configuration
(`npx -y nix-super-skill@0.8.0 mcp`). For development, run the built CLI
directly - no npm resolution is involved: `node dist/cli.js mcp`.

`~/.npm/_npx` keeps one directory per resolved package set and is never
garbage-collected, so old versions accumulate; remove stale entries with
`rm -rf ~/.npm/_npx` (the next `npx` call recreates what it needs).
`npm cache clean --force` does not remove `_npx`.

**Long evaluations:** `nix.eval` accepts an optional `timeoutMs` (integer,
1000-3600000; default `nix.maxBuildTime`, 300000 ms = 5 min). When it expires,
the error names the parameter to raise. The MCP client's request timeout must
be at least as long as the server-side timeout, so raise both for long NixOS
evaluations. If the server cannot start, the CLI prints the command, the
resolved CLI path and mode, and the remedy on stderr.

### MCP prompts and resources

Every MCP server registers the same prompts and read-only resources at startup:

| Kind | Name / URI | Arguments | What it does |
|------|------------|-----------|--------------|
| Prompt | `nix-workflow` | `task` (required) | Prepends the tool-first protocol to the task: call `nix.*` tools before the nix CLI, and read USAGE.md before mutating operations. |
| Prompt | `nix-knowledge` | `question` (required) | Template for `nix.knowledge.query` that asks for cited sources and honest mode/`degradedReason` reporting. |
| Resource | `skill://nix-super-skill/SKILL.md` | - | Packaged SKILL.md quickstart (`text/markdown`, read-only). |
| Resource | `skill://nix-super-skill/USAGE.md` | - | Packaged agent usage contract (`text/markdown`, read-only). |

Hosts turn MCP prompts into user-invoked commands:

- OpenCode: `/nix-super-skill:nix-workflow <task>` - verified: the connected server appears in `GET /api/command` as `nix-super-skill:nix-workflow`. Arguments are split like shell words, so quote a multi-word task: `/nix-super-skill:nix-workflow "build the dev shell"`.
- Claude Code: `/mcp__nix-super-skill__nix-workflow` (expected naming, not verified here - the directory must be trusted first).
- Other MCP clients: prompts appear in `prompts/list` and are invoked through the host's own UI; resources are listed with `resources/list` and read with `resources/read`.

Unknown prompt names, missing required arguments, unknown resource URIs, and a missing packaged file are reported as clear errors instead of empty content.

### Host integration status

Status per host and layer. "Validated" means an executable check or a recorded agent session, not universal support. "Generated, not tested" means the installer writes the host's documented configuration but the host never executed it. See the [host support and execution matrix](./docs/public/host-support.md) for evidence and the deterministic check.

Layers: **discovery** (host finds the configuration), **instructions** (skill or instruction files loaded), **MCP** (server connection), **tools** (tool listing and invocation), **hooks / slash commands** (host-specific extensions).

| Host | Discovery | Instructions | MCP | Tools | Hooks / slash commands |
|------|-----------|--------------|-----|-------|------------------------|
| Generic MCP client | N/A | N/A | Validated | Validated | N/A |
| OpenCode | Validated | Validated (skill expanded on plugin attach) | Validated (agent session) | Validated (agent session) | Validated (plugin load + prompt hook) |
| Claude Code | Validated (registration) | Not tested | Validated (connect with seeded trust and raised timeout; untrusted dirs stay Pending approval, see #184) | Not tested | Not tested (command files and hook adapter generated) |
| Codex | Validated | Validated (instruction loading; model behavior not tested) | Validated | Validated | N/A |
| Gemini | Validated (`agy mcp list` reads the installed registration) | Generated, not tested | Generated, not tested (connecting needs an authenticated agy session) | Not tested | N/A (no hook shipped) |

Native discovery and loading differ by host. MCP interoperability does not imply that every host automatically installs the skill, registers hooks, or exposes slash commands. In OpenCode v2.4.3, `opencode debug config` resolves a project MCP server while `opencode mcp list` has been inconsistent (`connected`, `pending`, `failed`, or not listed); treat `debug config` as authoritative for discovery.

The Gemini installer writes skill files, an `mcpServers` entry to `config/mcp_config.json` (agy) and `settings.json` (legacy gemini-cli), and a `GEMINI.md` block. Only MCP registration discovery has been executed: `agy mcp list` in an isolated `HOME` listed `nix-super-skill` as enabled, and a second install was byte-identical. Whether agy loads skills or `GEMINI.md`, and whether it connects to the server, needs an authenticated session and was not tested. Gemini discovers skills by injecting their name and description into the prompt and lets the **model** decide to call `activate_skill`; the user then confirms before the SKILL.md body is loaded. That is not deterministic like the OpenCode plugin's prompt hook.

### REST API

```bash
npx nix-super-skill rest --port 3000
```

REST listens on `127.0.0.1` by default. To expose it on another interface, set a bearer token explicitly:

```bash
NIX_SUPER_SKILL_AUTH_TOKEN="replace-with-a-secret" npx nix-super-skill rest --host 0.0.0.0 --port 3000
# Clients must send: Authorization: Bearer replace-with-a-secret
```

The API limits request bodies to 1 MiB and validates tool calls. Do not expose it publicly without also adding network-level controls.

### Knowledge Updater CLI

```bash
npx nix-super-skill update --list          # print registered updater jobs
npx nix-super-skill update --job nixpkgs-mining   # run one job once
npx nix-super-skill update                 # start the cron scheduler
```

Source mining is opt-in through `updater.mining` in `~/.config/nix-super-skill/config.yaml`:

```yaml
updater:
  githubToken: ghp_...
  mining:
    nixpkgs:
      channel: nixos-unstable
      revision: <nixpkgs-revision>
      query: postgresql
    github:
      repositories:
        - owner: NixOS
          repo: nixpkgs
          paths: [README.md]
        - owner: example
          repo: postgresql-examples
          paths: [examples/postgresql.nix]
          packages: [postgresql]
```

Without a `mining` section no mining jobs are registered. Mining writes normalized documents under the data directory, where `EmbeddingRebuild` can ingest them. GitHub chunks that are code files or contain fenced code become `Example` graph nodes with repository, revision, and path provenance; prose chunks stay searchable as `pattern` items. An `EXAMPLE_OF` edge is written only for package names declared in source metadata (the optional `packages` list above) and only when the matching `Package` node exists; package links are never inferred from document text. Nixpkgs mining creates those `Package` nodes from package metadata.

The legacy `nixpkgs-sync` and `github-examples` prototype jobs were removed: they were registered by default but could never succeed (nixpkgs indexing was not implemented and GitHub examples were not extracted or persisted). The bounded `nixpkgs-mining` and `github-mining` jobs replace them, so `update --list` only shows jobs that can do real work.

### Scheduled mining (opt-in)

The `Knowledge Index Updaters` workflow publishes only the documentation/wiki index. Its separate `mine-sources` job is skipped unless the repository variable `MINING_ENABLED` is `true`, and then:

- **GitHub mining runs automatically** when `MINING_GITHUB_REPOSITORIES` is set, bounded by file count, file size, and request timeout. Without it the job logs that GitHub mining is skipped.
- **Nixpkgs metadata mining runs automatically only when `MINING_NIXPKGS_ENABLED` is also `true`.** The job installs upstream Nix (`determinate: false`) from the pinned installer action, resolves the mutable channel branch to one immutable commit SHA (`git ls-remote`, falling back to `nix flake metadata`), and runs one bounded `nix search --json github:NixOS/nixpkgs/<revision>` pass with the configured query and package limit. The resolved revision is recorded in every mined document's provenance and in the job summary.
- The job uploads the mined documents and `source-sync` state as a two-day `mining-cache` artifact.

Either source can run alone; the job fails fast with a clear error when neither `MINING_GITHUB_REPOSITORIES` nor `MINING_NIXPKGS_ENABLED=true` is configured.

**How mining reaches the index:** the `rebuild-embeddings` job waits for mining to settle but treats it as optional: it runs only when `update-docs` and `update-wiki` succeeded (`!cancelled() && needs.update-docs.result == 'success' && needs.update-wiki.result == 'success'`), so a docs/wiki failure stays the visible failure instead of a downstream artifact error. It queries this run's artifacts through `gh api` (authenticated with the workflow's own `github.token`; the job needs `actions: read`), and only when a non-expired `mining-cache` artifact exists does it download it with the SHA-pinned `actions/download-artifact` action and merge `github/` and `nixpkgs/` documents into `/tmp/knowledge-cache` before `EmbeddingRebuild` runs. When mining was skipped or produced nothing, the job logs a "no mining artifact" notice and indexes documentation/wiki only. A detected artifact that fails to download, is empty, or contains no document JSON fails the job loudly instead of silently dropping mined content. The job summary records total documents/chunks plus the mined documents/chunks included. The index artifact contains no token or source-sync secrets.

**What remains manual:** running custom `updater.mining` jobs (for example `nix-super-skill update --job nixpkgs-mining` with your own config or a local nixpkgs checkout). The job publishes no npm package; when mining is enabled the knowledge-index artifact includes mined documents, and it is always published for docs/wiki.

The job fails when a source is empty, failed, or partial. A nixpkgs search truncated by the package limit is partial on purpose, so narrow `MINING_NIXPKGS_QUERY` or raise `MINING_NIXPKGS_LIMIT` instead of ignoring it. The job is bounded by a 45-minute timeout plus the per-command timeouts. The cache contains documents (with provenance) and sync state only, never the GitHub token.

Configure it with repository variables and a secret:

| Name | Kind | Purpose |
|------|------|---------|
| `MINING_ENABLED` | variable | Set to `true` to enable the scheduled mining job |
| `MINING_GITHUB_REPOSITORIES` | variable | JSON array of `{ "owner", "repo", "paths", "ref"? }` entries; required unless nixpkgs mining is enabled |
| `MINING_GITHUB_TOKEN` | secret | GitHub token for API requests; without it requests are anonymous and heavily rate-limited |
| `MINING_GITHUB_MAX_FILES_PER_REPOSITORY` | variable | Optional file limit per repository (default 100) |
| `MINING_GITHUB_MAX_BYTES_PER_FILE` | variable | Optional file size limit (default 262144) |
| `MINING_GITHUB_TIMEOUT_MS` | variable | Optional per-request timeout (default 30000) |
| `MINING_NIXPKGS_ENABLED` | variable | Set to `true` to also mine bounded nixpkgs package metadata (installs Nix) |
| `MINING_NIXPKGS_CHANNEL` | variable | Optional nixpkgs branch to resolve (default `nixos-unstable`) |
| `MINING_NIXPKGS_REVISION` | variable | Optional full 40-character commit SHA; skips branch resolution |
| `MINING_NIXPKGS_QUERY` | variable | Required when nixpkgs mining is enabled: `nix search` regex (for example `postgresql`) |
| `MINING_NIXPKGS_LIMIT` | variable | Optional maximum packages processed (default 1000) |
| `MINING_NIXPKGS_TIMEOUT_MS` | variable | Optional timeout for revision resolution and search (default 900000) |

```bash
gh variable set MINING_ENABLED --body true
gh variable set MINING_GITHUB_REPOSITORIES \
  --body '[{"owner":"NixOS","repo":"nixpkgs","paths":["README.md"]}]'
gh secret set MINING_GITHUB_TOKEN
# Optional nixpkgs metadata mining:
gh variable set MINING_NIXPKGS_ENABLED --body true
gh variable set MINING_NIXPKGS_QUERY --body postgresql
```

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    NIX SUPER SKILL (meta-skill)                 │
├─────────────────────────────────────────────────────────────────┤
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐           │
│  │  nix-core    │  │  nix-flakes  │  │  nix-devenv  │           │
│  │  (base)      │◄─┤  (flakes)    │◄─┤  (devenv)    │           │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘           │
│         │                 │                 │                    │
│  ┌──────▼─────────────────▼─────────────────▼───────┐           │
│  │        nix-knowledge-graph (vector MVP)          │           │
│  │  - Embeddings: nomic-embed-text-v1 (on demand)      │           │
│  │  - Vector: atomic JSON persistence              │           │
│  │  - Graph: embedded SQLite (node:sqlite)           │           │
│  │  - Sources: docs/wiki index; opt-in mining      │           │
│  └──────┬───────────────────────────────────────────┘           │
│         │                                                        │
│  ┌──────▼──────────────┐  ┌──────────────────────┐              │
│  │ nix-executor        │  │ docs/wiki updater    │              │
│  │ (timeout/limits)    │  │ (artifact index)     │              │
│  └─────────────────────┘  └──────────────────────┘              │
└─────────────────────────────────────────────────────────────────┘
```

## Tools Reference

The integrations expose the same 32 tools. This is the complete inventory; MCP `tools/list` (or `GET /tools` on the REST API) is authoritative for each tool's JSON Schema and argument names.

The inventory uses the canonical MCP names (`nix.eval`). Hosts rename the same
tool: OpenCode shows `nix-super-skill_nix_eval` directly and
`tools["nix-super-skill"].nix_eval` in Code Mode, Claude Code is expected to use
`mcp__nix-super-skill__<tool>` (the dot-vs-underscore form is unverified; the
implementation allows both), and Codex/generic MCP clients keep the dotted
name. See the [host support matrix](./docs/public/host-support.md).

**Access** marks whether a tool is read-only or can mutate state. Mutating tools write files, store paths, processes, or system configuration, so they need explicit user intent and a concrete target.

### Core (`nix.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `eval` | Read-only | Evaluate a Nix expression or file (exactly one of `expression` or `file`) with an optional `timeoutMs` and output limits |
| `build` | Mutating | Build a derivation and return its store paths |
| `run` | Mutating | Run a package ephemerally (executes the package's code) |
| `develop` | Mutating | Run an argv command inside a flake devShell (`nix develop <flake> --command <argv...>`); returns exit code, stdout, stderr, timeout and duration |
| `search` | Read-only | Search nixpkgs packages |
| `option` | Read-only | Look up NixOS options through the standalone `nixos-option` executable, with a local nixpkgs evaluation fallback |
| `doctor` | Read-only | Run Nix environment diagnostics |

`nix.option` note: `nixos-option` has no selective display, so the executor rejects a call when any display flag (`showType`, `showDescription`, `showDefault`, `showExample`) is `true`. The schema defaults them to `false`; setting one to `true` is rejected with an explanation that `nixos-option` always prints full details. When the executable is not on `PATH`, the tool falls back to evaluating nixpkgs locally with `nix eval` (nothing is installed) and reports `metadata.backend: "nixpkgs-eval"` with `degraded: true`; if that cannot run either, the error includes the `nix profile install nixpkgs#nixos-option` hint.

### Flakes (`nix.flake.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `init` | Mutating | Initialize from a packaged template name or template flake reference into `targetDir` (`overwrite` is rejected; use an empty directory) |
| `show` | Read-only | Show flake outputs with types, as JSON |
| `check` | Read-only | Run full flake checks (evaluation, builds, tests) |
| `update` | Mutating | Update all or selected flake inputs (rewrites `flake.lock`) |
| `template` | Read-only (`list`/`show`), Mutating (`create`) | List or show packaged templates, or create a project from one |

### Devenv (`nix.devenv.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `up` | Mutating | Start devenv processes with process-compose |
| `shell` | Mutating | Enter the devenv shell or run a command in it |
| `generate` | Mutating | Write `devenv.yaml` from a language/framework/services specification |
| `validate` | Read-only | Validate `devenv.yaml` syntax and required fields |
| `export` | Mutating | Export devenv configuration to Docker Compose or CI format |

### Direnv (`nix.direnv.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `generate` | Mutating (statically classified because `write` is a per-call argument; `write: false` only returns a preview and writes no file) | Generate `.envrc` (`use flake` or `use devenv`); returns content by default, writes only with `write: true`, and replaces an existing file only with `force` (kept as `.envrc.bak`) |
| `status` | Read-only | Report whether direnv is on `PATH` and its version, whether `.envrc` exists, and whether it appears allowed (never executes it) |

`nix.direnv.generate` never runs `direnv allow`: allowing an `.envrc` executes shell code, so trusting it stays a user action. `use flake` / `use devenv` need direnv plus nix-direnv (or devenv's direnv support). Set `nix.direnvExec: true` to run Nix commands through `direnv exec <dir>` when the command cwd has an `.envrc`.

### NixOS (`nix.nixos.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `rebuild` | Mutating | Rebuild the system configuration: `switch`, `boot`, `test`, `build-vm`, or `dry-activate` |
| `option` | Read-only | Exact NixOS option lookup with full details |
| `module.gen` | Mutating | Write a NixOS module skeleton to `outputDir` |
| `hardware` | Mutating | Generate `hardware-configuration.nix` from `nixos-generate-config --show-hardware-config` |
| `test` | Mutating | Build and run a NixOS VM test, or run `nixos-rebuild test` when `vm` is `false` |

### Home Manager (`nix.hm.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `switch` | Mutating | Apply a Home Manager configuration; requires an explicit `flake` or `config` (never an implicit one) |
| `generate` | Mutating | Write `home.nix` for a username, with optional packages and dotfiles |
| `news` | Read-only | Read Home Manager news entries (falls back to the releases page) |

### Knowledge (`nix.knowledge.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `query` | Read-only | Semantic search over indexed knowledge (docs, wiki, nixpkgs, examples) |
| `graph` | Read-only | Bounded graph expansion from an indexed node or knowledge-item ID |
| `example` | Read-only | Find mined code examples explicitly linked to a package (`EXAMPLE_OF`); requires declared package metadata and a matching `Package` node |

Vector search returns at most `k` items ordered by descending cosine similarity. A hit is kept only when its score is **strictly greater** than `knowledgeGraph.minScore` (default `0.1`, the historical fixed cutoff; valid range `-1..1`). Set `minScore: -1` to always return the top k, or raise it to keep only strong matches. Items without a usable embedding score `0`, so a positive cutoff excludes them. The same default applies when `VectorStore` is constructed directly without `minScore`.

**First use bootstraps itself.** On the first `nix.knowledge.query` call, an empty index is filled from the knowledge documents shipped with the package (the `knowledge/` directory in the installed package). Each call indexes a bounded slice of the packaged chunks that match the question and are not indexed yet (at most 12 by default), so first use stays fast and the index grows as topics are asked about. The bootstrap is idempotent (indexed chunks are recognized by id, content hash, and stored embedding), runs under a cross-process file lock, and is bounded by file, size, and chunk limits, with its time budget enforced between embedding batches. It never delays non-knowledge tools. If the embedding model cannot run (offline with no cached model), the documents are indexed without embeddings and queries use keyword search instead: the result reports `mode: "lexical"` with `degradedReason: "embedding_unavailable"`, and is never presented as hybrid.

```bash
npx nix-super-skill knowledge            # build the complete packaged knowledge index, showing counts before/after
npx nix-super-skill knowledge --status   # only report the current index and data directory
npx nix-super-skill knowledge --force    # rebuild even when everything is already indexed
```

### Pipelines (`nix.pipeline.*`)
| Tool | Access | Purpose |
|------|--------|---------|
| `run` | Mutating (dry run is read-only) | Execute a composed YAML pipeline, or plan it with `dryRun: true` |
| `list` | Read-only | List available pipelines |

## YAML Pipelines

Seven YAML pipelines ship in `src/pipelines/`: `ci-pipeline`, `debug-build`, `generate-module`, `migrate-shell`, `new-project`, `optimize-closure`, and `update-flake`. Run `nix.pipeline.list` for the live names.

### `nix.pipeline.run` signature

```json
{
  "pipeline": "<name from nix.pipeline.list>",
  "params": { "<parameter>": "<value>" },
  "dryRun": false
}
```

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `pipeline` | string | yes | Pipeline name; an unknown name returns `Pipeline not found: <name>` |
| `params` | object | yes | Pipeline parameters, validated against that pipeline's schema. Pass `{}` when it has none |
| `dryRun` | boolean | no (default `false`) | Plan only: see below |

`params` is required even when empty, and `dryRun` is a sibling of `params`, not a parameter inside it (`params: { dryRun: true }` is rejected as an unknown parameter). The `params` object is nested: do not put pipeline parameters at the top level next to `pipeline`.

### Dry run vs real run

- **Dry run** (`dryRun: true`) validates `pipeline` and `params`, interpolates every step's parameters, and returns the planned steps with `tookMs: 0` and `success: true`. No tool executes, so nothing is written, built, or switched, and the result carries `metadata: { dryRun: true }` plus empty `outputs`.
- **Real run** (`dryRun` omitted or `false`) executes the steps in dependency order. Each step's result is recorded with its real `success`, `output`, `error`, and `tookMs`; the run stops at the first failing step and returns `Step <id> failed: <error>`, and `outputs` is populated from the pipeline's declared output references.

A successful dry run only proves that the pipeline name and parameters are valid and that interpolation resolves; it does not prove that the steps will succeed.

```json
{ "pipeline": "new-project", "params": { "language": "nodejs", "projectName": "demo" }, "dryRun": true }
```

A dry-run is a plan, not an execution: the top-level result and every step carry `dryRun: true` and no tool is called. Pipeline parameters that are embedded in Nix source are encoded as Nix values with `{{#nix name}}` (paths use `{{#nix-path name}}`); raw `{{name}}` interpolation into a `nix.eval` expression is rejected when the pipeline is loaded. `nix.pipeline.run` itself is classified `high-risk` because it can execute any step tool.

## Required parameters per pipeline

| Pipeline | Required parameters | Optional parameters | Steps (tools) |
|----------|---------------------|---------------------|---------------|
| `new-project` | `language` (`rust`, `python`, `nodejs`, `go`, `haskell`), `projectName` | `projectDir`, `allowAbsoluteProjectName` (default `false`), `framework`, `template`, `useNixosModule` (default `false`) | `nix.flake.init` → `nix.devenv.generate` → `nix.devenv.validate` → `nix.build` |
| `migrate-shell` | `shellPath`, `targetDir` | `template` | `nix.eval` → `nix.flake.init` → `nix.devenv.generate` |
| `debug-build` | `buildPath`, `errorLog` | — | `nix.eval` (error/deps/nixpkgs) → `nix.knowledge.query` |
| `optimize-closure` | `flakePath` | `targetSize` | `nix.eval` (closure/large packages/report) → `nix.knowledge.query` |
| `ci-pipeline` | `projectName`, `language` | `systems` (default `["x86_64-linux", "aarch64-linux"]`) | `nix.eval` |
| `update-flake` | `flakePath` | `inputs` (array) | `nix.flake.update` → `nix.flake.check` |
| `generate-module` | `moduleType` (`nixos`, `home-manager`), `moduleName`, `outputDir` | — | `nix.nixos.module.gen` |

The same table is in USAGE.md, shipped with the skill manifest.

For `new-project`, the target directory is resolved once and reused by every step. Pass an absolute `projectDir` for an explicit target. With only a bare `projectName`, the project is created in a fresh directory under the OS temp directory (never in `$HOME`) and the real location is returned in the `projectDir` output. An absolute `projectName` is rejected unless `allowAbsoluteProjectName: true` is passed, and any `..` path segment is rejected.

### Validation reports every error

Parameter validation collects all problems before returning, so one call reports every missing, unknown, or invalid value. For example:

```json
{ "pipeline": "new-project", "params": { "language": "invalid", "project": "demo", "unknown": true } }
```

returns:

```text
Missing required parameter: projectName; Unknown parameters: project, unknown; Parameter language must be one of: rust, python, nodejs, go, haskell
```

Correct every reported value and retry. A missing `params` field is rejected earlier by the tool's JSON Schema with `Invalid arguments for nix.pipeline.run: / must have required property 'params'`.

All seven files are validated at load time, copied into the npm package, and exercised in integration tests. Some workflows still require their external files and CLIs to produce meaningful results; `optimize-closure`, for example, expects the referenced `pkgs/*.nix` files.

## Errors and Recovery

Tool results are structured: `{ success, data?, error?, metadata? }`. Over MCP a failure sets `isError: true` with the error text; over REST it returns HTTP 400 with `{ success: false, error }`. Read `metadata.code` when present.

| Symptom | Meaning | What to do |
|---------|---------|------------|
| `Invalid arguments for <tool>: ... must have required property ...` (`metadata.code: INVALID_ARGUMENTS`) | The call does not match the tool's JSON Schema; nothing executed | Read the listed issues (all are reported at once), fix the arguments, and retry |
| Pipeline `Missing required parameter: ...; Unknown parameters: ...; Parameter <name> must be ...` | Pipeline parameter validation failed; no step executed | Correct every reported value and retry |
| `Nix binary not found: <binary>` (`metadata.code: NIX_NOT_FOUND`) | The configured Nix binary is not on `PATH` | Install Nix or set `nix.nixBinary` / `NIX_SUPER_SKILL_NIX_BINARY`; do not fake or assume the result |
| `Nix command timed out after <ms>ms: <command>` (`metadata.code: TIMEOUT`) | The command exceeded its timeout and was killed; the process may have written partial output | Inspect whether an artifact was partially written before retrying. For `nix.eval`, raise its `timeoutMs` parameter (max 3600000) or `nix.maxBuildTime`, and raise the MCP client request timeout to match |
| `Nix command failed: <command>` (`metadata.code: COMMAND_FAILED`, with `exitCode` and truncated `stdout`/`stderr`) | Nix exited non-zero | Read the reported stderr; a timeout is never reported as success |
| `Step <id> failed: <error>` | A pipeline step failed; earlier steps already ran | Inspect the `steps` array in the metadata for what completed before retrying |
| MCP server disconnects or the client reports a transport error | The connection dropped; in-flight calls may have unknown outcome | Restart the client/server, re-list tools with `tools/list`, and re-check state before calling again |

Never retry a mutating operation blindly after an ambiguous failure (timeout, disconnect, or partial error): re-read the target directory or system state first.

## Configuration

```yaml
# ~/.config/nix-super-skill/config.yaml
nix:
  nixBinary: "nix"
  experimentalFeatures: ["flakes", "nix-command", "ca-derivations"]
  sandbox: true
  maxBuildTime: 300000
  direnvExec: false # run commands through `direnv exec <dir>` when <dir>/.envrc exists

knowledgeGraph:
  embeddingsModel: "nomic-embed-text-v1"
  vectorDb: "sqlite-vec" # Reserved; does not select the persistence backend
  vectorBackend: "sqlite" # Vector index persistence: "sqlite" (default, vector-store.sqlite) or "json" (vector-store.json)
  graphDb: "sqlite" # Embedded graph backend; "kuzu" is retained only for config compatibility
  dataDir: "~/.cache/nix-super-skill"
  topK: 10 # Default result limit for knowledge queries
  graphDepth: 2 # Default graph expansion depth for knowledge queries (capped at 4)
  minScore: 0.1 # Vector-search similarity cutoff (-1..1); hits must score strictly above it

updater:
  autoUpdate: true
  updateInterval: "24h"
```

Configuration precedence is defaults → YAML → environment. Use `NIX_SUPER_SKILL_CONFIG` for a custom file. Common overrides include `NIX_SUPER_SKILL_NIX_BINARY`, `NIX_SUPER_SKILL_DATA_DIR`, `NIX_SUPER_SKILL_SANDBOX`, `NIX_SUPER_SKILL_MAX_BUILD_TIME`, `NIX_SUPER_SKILL_DIRENV_EXEC`, `NIX_SUPER_SKILL_MIN_SCORE`, `NIX_SUPER_SKILL_VECTOR_BACKEND`, `NIX_SUPER_SKILL_LOG_LEVEL`, and `NIX_SUPER_SKILL_GITHUB_TOKEN` (or `GITHUB_TOKEN`).

## Development

```bash
# Clone and install
git clone https://github.com/enerBydev/nix-super-skill
cd nix-super-skill
npm ci

# Build, test, enforce coverage, and verify the package
npm run verify

# Run MCP server
npm run mcp

# Run REST API
npm run rest
```

## Requirements

- **Node.js** ≥ 22.15 (CI also tests Node.js 24)
- **Nix** with flakes enabled (`nix --version` ≥ 2.18)
- **Devenv** (optional, for `nix.devenv.up`/`shell`; `nix.devenv.generate` writes `devenv.nix`)
- **nixos-option** (optional: `nix.option`/`nix.nixos.option` use it when installed and otherwise fall back to a local nixpkgs evaluation; `nix profile install nixpkgs#nixos-option`)
- **direnv** (optional, for `nix.direnv.*` and `nix.direnvExec`; pair it with nix-direnv)
- Embedding models are loaded on demand through `@huggingface/transformers`; the first use may download model files

## Releases

Releases use Release Please and Conventional Commits. A release PR proposes version and changelog changes for review; merging it creates the GitHub Release and tag, which then gates npm publication on the full release checks. See [Release process](./docs/public/releases.md).

## License

MIT © Nix Community