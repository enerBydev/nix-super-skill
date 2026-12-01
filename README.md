# Nix Super Skill

> **Active Nix knowledge pipeline for AI agents** — OpenCode, Claude Code, Codex, and any MCP-compatible client.

[![npm version](https://img.shields.io/npm/v/nix-super-skill.svg)](https://www.npmjs.com/package/nix-super-skill)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![OpenCode Skill](https://img.shields.io/badge/OpenCode-Skill-blue.svg)](https://opencode.ai)

## Features

- **Nix Operations**: Safe `eval`, `build`, `run`, `search`, `option`, `doctor` with sandboxing and timeouts
- **Flakes Management**: `init`, `show`, `check`, `update`, `template` from any git template
- **Devenv Integration**: `up`, `shell`, `generate`, `validate`, `export` to Docker/CI
- **Knowledge Graph**: Hybrid RAG (vector + graph) over NixOS manual, nixpkgs, wiki, GitHub examples
- **Pipelines**: Composable YAML workflows for new projects, migrations, debugging, optimization
- **Multi-Agent**: Native OpenCode tools, Claude Code MCP + slash commands, Codex MCP, Generic MCP/REST
- **Auto-Updaters**: Daily nixpkgs sync, weekly docs/wiki/GitHub mining, incremental embeddings
- **Observability**: OpenTelemetry traces, Prometheus metrics, structured JSON logs, health endpoint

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
│  │           nix-knowledge-graph (RAG + Graph)      │           │
│  │  - Embeddings: nomic-embed-text (local)          │           │
│  │  - Vector: sqlite-vec (embedded)                 │           │
│  │  - Graph: Kuzu (embedded, Cypher)                │           │
│  │  - Sources: NixOS manual, nixpkgs, wiki, GitHub  │           │
│  └──────┬───────────────────────────────────────────┘           │
│         │                                                        │
│  ┌──────▼──────────────┐  ┌──────────────────────┐              │
│  │ nix-executor        │  │ nix-updater          │              │
│  │ (safe Nix CLI)      │  │ (auto-sync)          │              │
│  └─────────────────────┘  └──────────────────────┘              │
└─────────────────────────────────────────────────────────────────┘
```

## Tools Reference

### Core (`tools.nix.*`)
| Tool | Description |
|------|-------------|
| `eval` | Evaluate Nix expression safely |
| `build` | Build derivation, return store path |
| `run` | Run package ephemerally |
| `search` | Search nixpkgs packages/options |
| `option` | Deep NixOS option lookup |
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
| `query` | Semantic search over Nix knowledge |
| `graph` | Graph traversal (option dependencies) |
| `example` | Find real GitHub examples |

### Pipelines (`tools.nix.pipeline.*`)
| Tool | Description |
|------|-------------|
| `run` | Execute composed pipeline |
| `list` | List available pipelines |

## Built-in Pipelines

- `new-project` — Language → flake + devenv + CI
- `migrate-shell` — shell.nix → flake + devenv
- `debug-build` — Failed build → diagnostic report
- `optimize-closure` — Analyze + reduce store size
- `ci-pipeline` — Generate GitHub Actions + cachix

## Configuration

```yaml
# ~/.config/nix-super-skill/config.yaml
nix:
  nixBinary: "nix"
  experimentalFeatures: ["flakes", "nix-command", "ca-derivations"]
  sandbox: true
  maxBuildTime: 300000

knowledgeGraph:
  embeddingsModel: "nomic-embed-text"
  vectorDb: "sqlite-vec"
  graphDb: "kuzu"
  dataDir: "~/.cache/nix-super-skill"

updater:
  autoUpdate: true
  updateInterval: "24h"
  nixpkgsChannels: ["nixos-unstable", "nixos-24.11"]
```

## Development

```bash
# Clone and install
git clone https://github.com/enerBydev/nix-super-skill
cd nix-super-skill
npm install

# Build and test
npm run build
npm test

# Run MCP server
npm run mcp

# Run REST API
npm run rest
```

## Requirements

- **Node.js** ≥ 20
- **Nix** with flakes enabled (`nix --version` ≥ 2.18)
- **Devenv** (optional, for devenv tools)
- **Ollama** (optional, for local embeddings: `ollama pull nomic-embed-text`)

## License

MIT © Nix Community