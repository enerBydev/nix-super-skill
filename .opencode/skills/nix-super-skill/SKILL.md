---
name: nix-super-skill
description: Use for Nix work - flakes, devenv, NixOS, Home Manager, nixpkgs, build debugging, migrations. Quickstart for the nix.* MCP tools.
---

# Nix Super Skill

Prefer the `nix` CLI for ordinary Nix work. Use these tools when you need mined Nix knowledge, NixOS option lookup, structured validation, or a pipeline.

## Examples

- Run in a devShell: `nix.develop` `{ "flake": ".", "command": ["jq", "--version"] }`
- NixOS option: `nix.option` `{ "pattern": "services.postgresql.enable" }` (uses nixos-option when installed, otherwise evaluates nixpkgs locally; check `metadata.backend`)
- Mined knowledge: `nix.knowledge.query` `{ "question": "how to configure postgresql in nixos" }`
- Flake outputs: `nix.flake.show` `{ "flake": "." }`

Code Mode: `tools["nix-super-skill"].nix_develop({ flake: ".", command: ["jq", "--version"] })`

## Safety

Read-only tools (`nix.eval`, `nix.search`, `nix.option`, `nix.flake.show`, `nix.flake.check`, `nix.pipeline.list`) are safe. Mutating/high-risk: `nix.build`, `nix.run`, `nix.develop`, `nix.devenv.*`, `nix.nixos.*`, `nix.hm.switch`, `nix.pipeline.run` - require explicit user intent and a concrete target; never run them speculatively. Invalid arguments return validation errors describing the schema issue - fix and retry. USAGE.md has the full contract (pipelines, error recovery) when needed.

If the `nix.*` tools are missing, register the MCP server yourself (`nix-super-skill install` does this automatically): `opencode mcp add nix-super-skill -- npx -y nix-super-skill mcp`
