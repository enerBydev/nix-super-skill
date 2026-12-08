# Agent Usage Contract

This manifest is an inventory, not an argument schema. Use MCP `tools/list` for live descriptions and JSON schemas before constructing a tool call.

## Safety

- Start read-only: `nix.eval`, `nix.search`, `nix.option`, `nix.flake.show`, `nix.flake.check`, `nix.pipeline.list`.
- Mutating operations (`nix.nixos.*`, `nix.hm.switch`, `nix.devenv.up`, `nix.build`, `nix.run`) require explicit user intent and a concrete target configuration. Never run them speculatively or against an unspecified host.
- Generated projects and files are written under the requested `projectDir`. Read the artifact back and validate it instead of trusting the tool's success flag.
- `nix.knowledge.graph` uses the embedded SQLite graph backend with bounded traversal. Knowledge queries use reciprocal rank fusion when graph candidates contribute; otherwise they report `mode: "vector"` with a `degradedReason`. Do not present vector-only results as hybrid.

## Pipelines

Run `nix.pipeline.list` for the live names. Always start with `dryRun: true`:

```json
{ "pipeline": "new-project", "params": { "language": "nodejs", "projectName": "demo" }, "dryRun": true }
```

| Pipeline | Required parameters | Optional parameters |
|----------|---------------------|---------------------|
| `new-project` | `language` (`rust`, `python`, `nodejs`, `go`, `haskell`), `projectName` | `framework`, `template`, `useNixosModule` |
| `migrate-shell` | `shellPath`, `targetDir` | `template` |
| `debug-build` | `buildPath`, `errorLog` | — |
| `optimize-closure` | `flakePath` | `targetSize` |
| `ci-pipeline` | `projectName`, `language` | `systems` |
| `update-flake` | `flakePath` | `inputs` |
| `generate-module` | `moduleType` (`nixos`, `home-manager`), `moduleName`, `outputDir` | — |

Parameter validation reports missing, unknown, or invalid values; correct every reported value and retry.

## Errors and recovery

- A parameter error means nothing executed; correct the reported values and retry. More than one validation round may be needed.
- `NIX_NOT_FOUND` means the Nix binary is unavailable; do not fake a result.
- A timeout is not success; inspect whether an artifact was partially written before retrying.
- If the MCP server disconnects, restart the client/server and re-list tools before calling them.
- Never retry a mutating operation blindly after an ambiguous failure.

## Host integration

- Generic MCP stdio, OpenCode MCP tools, and Codex MCP discovery have been exercised.
- In the tested OpenCode version, `opencode mcp list` did not display a project server even though `opencode debug config` resolved it. Verify with `debug config` before concluding MCP is unavailable.
- Claude Code requires a trusted directory before it health-checks a server.
- Gemini and host-specific hooks/slash commands are not verified. Do not claim universal native support.

## Configuration

Runtime defaults are defined by the configuration schema in `src/core/config.ts` and summarized in the package README. `skill.yaml` is skill metadata, not the runtime default source. Configuration can be provided through `~/.config/nix-super-skill/config.yaml` or documented environment variables.
