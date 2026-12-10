# Security Model

## Execution boundaries

- Nix's build sandbox is not a general sandbox for `nix run`, impure evaluation, or system configuration changes.
- Child processes have timeouts and output limits. Client-side cancellation cannot guarantee cancellation of work already submitted to the Nix daemon.
- `nix.hm.switch` requires an explicit `flake` or `config`. NixOS rebuild requires an explicit `flake` or `config` target for `switch`, `boot` and `test`; implicit activation is rejected. `build-vm` and `dry-activate` do not require a target.
- Pipeline parameters interpolated into Nix source are encoded as Nix values (`{{#nix name}}`), never pasted as raw text; the loader rejects raw parameter interpolation in `nix.eval` expressions. `nix.eval`'s `strict` flag, which enables impure evaluation when false, must be a literal boolean and cannot be interpolated from a pipeline parameter. Generated Nix strings (Home Manager and module generators) are escaped as Nix string literals.
- Module and file names are validated and the resolved output path must stay under the requested output directory.
- Flake overwrite is rejected rather than deleting existing content.
- Every tool is classified as `read-only`, `mutating` or `high-risk` in a single registry, exposed as MCP tool annotations and enforced by REST access modes. MCP `destructiveHint` is only false for read-only tools: MCP defines false as additive-only updates, which cannot be guaranteed for tools that overwrite files or system state.
- `nix.pipeline.run` is a composite and is classified `high-risk`: it executes the tools named by the pipeline, so a REST client that can call it could reach any step tool (including `nix.nixos.rebuild`) regardless of the step's own classification. REST access is enforced at the tool boundary, not per pipeline step; do not expose `nix.pipeline.run` to untrusted clients. Inspect a pipeline with `dryRun: true` (no tools execute) before running it.

## REST

REST listens on `127.0.0.1` by default. Non-loopback hosts require a bearer token through `NIX_SUPER_SKILL_AUTH_TOKEN`:

```bash
NIX_SUPER_SKILL_AUTH_TOKEN="replace-with-a-secret" npx nix-super-skill rest --host 0.0.0.0
```

Clients must send `Authorization: Bearer <token>`. Request bodies are limited to 1 MiB and tool inputs are validated. Public deployments also need network-level controls and the hardening items listed in the roadmap.

## Documentation and credentials

Internal documentation belongs in the private `nix-super-skill-docs` submodule. Never commit tokens, credentials, or private URLs to either repository. Use GitHub Actions secrets for automation credentials.
