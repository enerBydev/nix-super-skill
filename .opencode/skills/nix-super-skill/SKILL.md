---
name: nix-super-skill
description: Use for Nix work - flakes, devenv, NixOS, Home Manager, nixpkgs, build debugging, migrations. Quickstart for the nix.* MCP tools.
---

# Nix Super Skill

For Nix work, call a Nix tool before running the `nix` CLI: tools return structured results, enforce safety classifications, and validate arguments. Use the CLI only when no tool covers the operation (e.g. `nix store gc`, daemon operations) or the command is interactive (e.g. `nix repl`), and say why.

## Tool names by host

Hosts rename the same tool - the suffix identifies it:

| Host | `nix.eval` appears as |
|------|----------------------|
| Codex / generic MCP | `nix.eval` |
| OpenCode (direct) | `nix-super-skill_nix_eval` |
| OpenCode Code Mode | `tools["nix-super-skill"].nix_eval` |
| Claude Code | `mcp__nix-super-skill__nix_eval` (expected, not verified here) - may also be the dot form `mcp__nix-super-skill__nix.eval` |
| Gemini CLI | `mcp_nix-super-skill_nix.eval` (expected, not verified here) |

## Examples

- Dev shell: `nix.develop` `{ "flake": ".", "command": ["jq", "--version"] }`
- NixOS option: `nix.option` `{ "pattern": "services.postgresql.enable" }` (check `metadata.backend`)
- Mined knowledge: `nix.knowledge.query` `{ "question": "how to configure postgresql in nixos" }`
- Flake outputs: `nix.flake.show` `{ "flake": "." }`
- direnv: `nix.direnv.status` `{ "projectDir": "." }`; `nix.direnv.generate` `{ "projectDir": ".", "mode": "flake", "write": true }`

Read USAGE.md before mutating tools or running pipelines.

If the MCP tools are unavailable, read "MCP startup, timeouts and fallback" in USAGE.md - do not guess Nix results.

## direnv

`.envrc` loads a per-directory environment: `use flake` for a flake devShell, `use devenv` for devenv. `direnv allow` trusts that file to run shell code - it is a user trust decision, so ask instead of running it yourself.

## Safety

Read-only tools (`nix.eval`, `nix.search`, `nix.option`, `nix.flake.show`, `nix.flake.check`, `nix.pipeline.list`) are safe. Mutating/high-risk: `nix.build`, `nix.run`, `nix.develop`, `nix.devenv.*`, `nix.nixos.*`, `nix.hm.switch`, `nix.pipeline.run` - require explicit user intent and a concrete target; never run them speculatively. Invalid arguments return validation errors describing the schema issue - fix and retry.
