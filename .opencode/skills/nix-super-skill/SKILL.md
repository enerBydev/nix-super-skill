---
name: nix-super-skill
description: Use for Nix work with AI agents - flakes, devenv, NixOS, Home Manager, nixpkgs packages, debugging Nix builds, and migrating existing projects. Exposes the nix.* MCP tool namespace.
---

# Nix Super Skill

Active Nix knowledge pipeline for AI agents. The MCP server exposes tools under the `nix.*` namespace: `nix.eval`, `nix.build`, `nix.run`, `nix.develop`, `nix.search`, `nix.option`, `nix.doctor`, `nix.flake.*`, `nix.devenv.*`, `nix.nixos.*`, `nix.hm.*`, `nix.knowledge.*`, and `nix.pipeline.*`.

- Read the bundled agent contract before constructing tool calls: `USAGE.md` (in the npm package: `.opencode/skill/nix-super-skill/USAGE.md`; copy it next to this file when installing the skill by hand). It covers safety classifications, pipeline parameters, and error recovery.
- This file is an inventory, not an argument schema. Call MCP `tools/list` for live tool descriptions and JSON schemas.
- Start read-only (`nix.eval`, `nix.search`, `nix.option`, `nix.flake.show`, `nix.flake.check`, `nix.pipeline.list`). Mutating tools (`nix.build`, `nix.run`, `nix.develop`, `nix.nixos.*`, `nix.hm.switch`, `nix.devenv.up`, `nix.pipeline.run`) need explicit user intent and a concrete target.
- If the `nix.*` tools are missing, register the server: `opencode mcp add nix-super-skill -- npx -y nix-super-skill mcp`.
