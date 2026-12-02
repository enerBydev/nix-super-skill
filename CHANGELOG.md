# Changelog

All notable changes to the Nix Super Skill will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Core Foundation**: NixExecutor with sandbox and timeout support, NixIndexer for package/option indexing, VectorStore with cosine similarity search, GraphDB with Cypher query support, EmbeddingPipeline with nomic-embed-text-v1, KnowledgeGraph with hybrid RAG, PipelineEngine with YAML pipeline execution, HealthChecker with component checks, structured logging with pino, OpenTelemetry tracing, Prometheus metrics, file-based cache with TTL
- **Sub-skill: nix-core**: 6 tools (eval, build, run, search, option, doctor), 4 knowledge docs, 2 prompts
- **Sub-skill: nix-flakes**: 6 tools (init, show, check, update, lock, template), 3 knowledge docs, 3 templates (rust-app, python-pkg, nodejs-app)
- **Sub-skill: nix-devenv**: 5 tools (up, shell, generate, validate, export), 4 knowledge docs
- **Sub-skill: nix-knowledge**: 3 tools (query, graph, example)
- **Sub-skill: nix-pipeline**: 2 tools (run, list)
- **Sub-skill: nix-nixos**: 5 tools (rebuild, option, module.gen, hardware, test), 4 knowledge docs
- **Sub-skill: nix-home-manager**: 3 tools (switch, generate, news), 3 knowledge docs
- **Pipelines**: new-project, migrate-shell, debug-build, optimize-closure, ci-pipeline, update-flake, generate-module
- **Updaters**: scheduler (cron-based), nixpkgs-sync, docs-sync, wiki-sync, github-examples, embedding-rebuild
- **Integrations**: OpenCode tools namespace, Claude Code MCP + slash commands, Codex MCP, Generic MCP/REST API
- **Observability**: Alert rules, metrics endpoint
- **Tests**: 15 test files, 66 tests passing, unit + integration + E2E + benchmarks
- **CI/CD**: GitHub Actions workflow for test, build, lint, typecheck

### Changed

- VectorStore: Switched from sqlite-vec to in-memory implementation for MVP compatibility with Node.js 24
- NixExecutor: Removed `--strict` flag from eval command for broader Nix version compatibility
- Scheduler: `runJobNow` now increments runCount and tracks lastRun/lastError

### Fixed

- TypeScript strict mode compliance across all source files
- Scheduler runCount tracking in runJobNow method
- Health check status when Nix is unavailable (returns degraded instead of error)

## [0.1.0] - 2026-12-01

### Added

- Initial release of Nix Super Skill
- Project scaffolding with TypeScript, Node.js 20+, vitest, eslint
- GitHub repository at github.com/enerBydev/nix-super-skill
- MIT License