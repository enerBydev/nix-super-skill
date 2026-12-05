# Nix Super Skill

> **Active Nix knowledge pipeline for AI agents** — OpenCode, Claude Code, Codex, and any MCP-compatible client.

[![npm version](https://img.shields.io/npm/v/nix-super-skill.svg)](https://www.npmjs.com/package/nix-super-skill)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![OpenCode Skill](https://img.shields.io/badge/OpenCode-Skill-blue.svg)](https://opencode.ai)

[Public documentation index](./docs/public/README.md) · Internal engineering docs: private [`nix-super-skill-docs`](https://github.com/enerBydev/nix-super-skill-docs) submodule at `docs/internal`

## Features

- **Nix Operations**: `eval`, `build`, `run`, `search`, `option`, `doctor` with timeouts; the Nix build sandbox is not a general execution security boundary
- **Flakes Management**: `init`, `show`, `check`, `update`, `template` from any git template
- **Devenv Integration**: `up`, `shell`, `generate`, `validate`, `export` to Docker/CI
- **Knowledge Search (MVP)**: Atomic JSON-persistent vector search; the graph backend is not implemented
- **Pipelines**: Seven validated YAML workflows with typed parameters, dependency checks, and interpolation
- **Multi-Agent**: OpenCode tools and MCP integration modules; see the implementation status below
- **Knowledge Updaters**: Daily documentation/wiki fetch and an indexed artifact; nixpkgs/GitHub mining remain prototypes
- **Observability**: OpenTelemetry traces, Prometheus metrics, structured JSON logs, health endpoint

## Implementation Status

| Capability | Status |
|------------|--------|
| Nix eval/build/run/search and diagnostics | Implemented; integration tests run when Nix is available |
| Flake and devenv tools | Implemented, with external CLI requirements |
| Vector knowledge search | MVP with atomic JSON persistence across restarts |
| Kuzu graph traversal and hybrid ranking | Placeholder, not available |
| YAML pipelines | Seven files loaded, validated, packaged, and exercised with mock tools |
| Programmatic fallback pipelines | `new-project`, `migrate-shell`, `debug-build` for legacy callers |
| Documentation/wiki index updater | Scheduled workflow publishes `vector-store.json` as an artifact |
| nixpkgs/GitHub example updaters | Prototypes; not connected to the persistent index |
| npm package and CLI | ESM package, exports, CLI, and clean-tarball smoke test in CI |
| REST API | Loopback by default; bearer token required for non-loopback hosts |
| Production readiness | Not claimed; graph ranking and broader source coverage are pending |

## Quick Start

### OpenCode (Primary)

```bash
opencode skill install github:enerBydev/nix-super-skill
```

Then in OpenCode:
```
> Use tools.nix.flake.init to create a Rust project with devenv
> Use tools.nix.devenv.up to start the dev environment
> Use tools.nix.knowledge.query to ask "how to configure postgresql in nixos"
```

### Claude Code (MCP)

Add to `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "nix-super-skill": {
      "command": "npx",
      "args": ["-y", "nix-super-skill", "mcp"]
    }
  }
}
```

Then use slash commands: `/nix:flake init`, `/nix:devenv up`, `/nix:knowledge query`

### Codex (MCP)

```json
{
  "mcpServers": {
    "nix-super-skill": {
      "command": "npx",
      "args": ["-y", "nix-super-skill", "mcp"]
    }
  }
}
```

### Standalone MCP Server

```bash
npx nix-super-skill mcp
```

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
│  │  - Graph: placeholder (not available)            │           │
│  │  - Sources: docs/wiki index; other prototypes   │           │
│  └──────┬───────────────────────────────────────────┘           │
│         │                                                        │
│  ┌──────▼──────────────┐  ┌──────────────────────┐              │
│  │ nix-executor        │  │ docs/wiki updater    │              │
│  │ (timeout/limits)    │  │ (artifact index)     │              │
│  └─────────────────────┘  └──────────────────────┘              │
└─────────────────────────────────────────────────────────────────┘
```

## Tools Reference

### Core (`tools.nix.*`)
| Tool | Description |
|------|-------------|
| `eval` | Evaluate a Nix expression with timeout and output limits |
| `build` | Build derivation, return store path |
| `run` | Run package ephemerally |
| `search` | Search nixpkgs packages |
| `option` | Exact NixOS option lookup via the standalone `nixos-option` executable |
| `doctor` | Environment diagnostics |

### Flakes (`tools.nix.flake.*`)
| Tool | Description |
|------|-------------|
| `init` | Initialize from template (github:user/repo#template) |
| `show` | Show flake outputs with types |
| `check` | Full flake check (all systems) |
| `update` | Selective input updates |
| `template` | List/create templates |

### Devenv (`tools.nix.devenv.*`)
| Tool | Description |
|------|-------------|
| `up` | Start devenv processes (process-compose) |
| `shell` | Enter devenv shell |
| `generate` | Generate devenv.yaml from spec |
| `validate` | Validate devenv config |
| `export` | Export to Docker/CI |

### Knowledge (`tools.nix.knowledge.*`)
| Tool | Description |
|------|-------------|
| `query` | In-memory semantic search over indexed knowledge |
| `graph` | Placeholder; graph backend is not implemented |
| `example` | Requires indexed examples; no persistent updater is connected yet |

### Pipelines (`tools.nix.pipeline.*`)
| Tool | Description |
|------|-------------|
| `run` | Execute composed pipeline |
| `list` | List available pipelines |

## YAML Pipelines

- `new-project` — Language → flake + devenv + validation/build (partial template coverage)
- `migrate-shell` — shell.nix → flake + devenv
- `debug-build` — Failed build → diagnostic report
- `optimize-closure` — Closure analysis workflow; expects the referenced `pkgs/*.nix` analysis files
- `ci-pipeline` — Generate CI configuration data
- `update-flake` — Update inputs and run flake check
- `generate-module` — Generate a NixOS/Home Manager module scaffold

All seven files are validated at load time, copied into the npm package, and exercised in integration tests. Some workflows still require their external files and CLIs to produce meaningful results.

## Configuration

```yaml
# ~/.config/nix-super-skill/config.yaml
nix:
  nixBinary: "nix"
  experimentalFeatures: ["flakes", "nix-command", "ca-derivations"]
  sandbox: true
  maxBuildTime: 300000

knowledgeGraph:
  embeddingsModel: "nomic-embed-text-v1"
  vectorDb: "sqlite-vec" # Reserved; current backend is atomic JSON
  graphDb: "kuzu" # Reserved; graph backend is a placeholder
  dataDir: "~/.cache/nix-super-skill"

updater:
  autoUpdate: true
  updateInterval: "24h"
  nixpkgsChannels: ["nixos-unstable", "nixos-24.11"]
```

Configuration precedence is defaults → YAML → environment. Use `NIX_SUPER_SKILL_CONFIG` for a custom file. Common overrides include `NIX_SUPER_SKILL_NIX_BINARY`, `NIX_SUPER_SKILL_DATA_DIR`, `NIX_SUPER_SKILL_SANDBOX`, `NIX_SUPER_SKILL_MAX_BUILD_TIME`, `NIX_SUPER_SKILL_LOG_LEVEL`, and `NIX_SUPER_SKILL_GITHUB_TOKEN` (or `GITHUB_TOKEN`).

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
- **Devenv** (optional, for devenv tools)
- **nixos-option** (optional, for exact NixOS option lookup)
- Embedding models are loaded on demand through `@huggingface/transformers`; the first use may download model files

## Releases

Releases use Release Please and Conventional Commits. A release PR proposes version and changelog changes for review; merging it creates the GitHub Release and tag, which then gates npm publication on the full release checks. See [Release process](./docs/public/releases.md).

## License

MIT © Nix Community