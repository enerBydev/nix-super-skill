# Tool contracts and limitations

This page records the current behavior of the Nix tool surface and its
deliberately documented limitations. Each tool either works on its default path
or fails with a clear error; the limits below are what still depends on the host.

## Flake templates (`nix.flake.init`, `nix.flake.template`)

- Templates ship with the package: `scripts/copy-assets.mjs` copies
  `src/skills/nix-flakes/templates` into
  `dist/skills/nix-flakes/templates`, and `nix.flake.template create` copies
  `dist/skills/nix-flakes/templates/<name>/` into `targetDir`. No network and no
  template registry URL is involved.
- `nix.flake.init` copies a packaged template name the same way and only shells
  out to `nix flake init -t <template>` for real flake references (a local
  `path:` template included). The `new-project` and `migrate-shell` pipelines
  now default to packaged template names (`rust-app`, ..., `migrated-project`).
- Templates carry the `flake.nix` skeleton only (plus `devenv.nix` for
  `rust-app` and `migrated-project`); project-specific files such as
  `Cargo.toml` or `pkgs/<name>/default.nix` are still referenced by the template
  flake and must be created by the user (or by `nix.devenv.generate`).
- `overwrite` remains unsupported: both tools refuse a non-empty target
  directory with an explicit error instead of passing `--force`.

## `nix.nixos.module.gen`

- Generates a single attribute set (`{ options = ...; config = ...; meta = ...; }`)
  that parses with `nix-instantiate --parse`; `enableOption: false` emits no
  `mkIf` on an undefined `enable`.
- Attribute names are emitted as quoted Nix attribute names when needed
  (`"my-service"`), and the package option defaults to `pkgs.<moduleName>` only
  when the name is a valid Nix identifier.

## `nix.option`

- The selective-display flags default to `false`. Only explicit `true` values
  are rejected, because the standalone `nixos-option` executable always prints
  type, description, default and example together and has no flags to hide
  them.
- `nixos-option` is a separate binary (`nixpkgs#nixos-option`) that is not part
  of Nix. When it is not on `PATH`, `nix.option` and `nix.nixos.option` fall
  back to evaluating nixpkgs locally with `nix eval` (an empty NixOS
  configuration, `--impure`, 5 minute timeout, nothing installed) and return
  structured data with `metadata.backend: "nixpkgs-eval"` and
  `degraded: true`. The fallback uses `nix.nixpkgsPath` when configured and the
  `nixpkgs` flake otherwise. When neither nixos-option nor the fallback can
  run (no `nix`, no nixpkgs, no network), the tool returns an actionable error
  including the `nix profile install nixpkgs#nixos-option` hint - never a
  fabricated answer.
- Fallback data describes an empty configuration, not the host's
  `/etc/nixos` configuration, so values that depend on user modules can differ.
  `metadata.backend` distinguishes the two sources.
- `exact` is accepted for schema compatibility but has no effect: the
  executable resolves one exact option path, so wildcard patterns are not
  supported.

## `nix.search`

- `packages` works through `nix search --json nixpkgs <query>`.
- `options` and `modules` need a nixpkgs checkout to evaluate, so the tool
  schema advertises only `packages` and the executor rejects other types with
  `Unsupported search type: <type>`. `nix.option` / `nix.nixos.option` cover
  option lookups.

## `nix.eval`

- `timeoutMs` is optional (integer, 1000-3600000). Without it the evaluation
  uses `nix.maxBuildTime` (default 300000 ms = 5 min). On expiry the error names
  `timeoutMs`, the maximum and the configured default. The MCP client request
  timeout must be at least as long as the server-side timeout.
- Evaluating a whole subtree can force options that nixpkgs removed or never
  defined. Detection is **best-effort** over the nixpkgs wordings known today
  (`can no longer be used`, `has been removed`, `is no longer available`, and
  `does not exist` for undefined options): the error names the option and
  suggests querying it directly with `nix.option { pattern = "..." }` or
  evaluating a narrower attribute path, and the metadata carries
  `hint: "REMOVED_OPTION"` or `hint: "UNDEFINED_OPTION"`. An unknown wording
  falls back to the raw trace. This is a nixpkgs option error, not a failure of
  the repository being evaluated.

## `nix.doctor`

- Runs `nix config check` (Nix 2.35+) and falls back to the deprecated
  `nix doctor` alias only when the command is unavailable.
- Does not pass the restricted `sandbox` setting: an untrusted user cannot
  override it, so Nix would only warn and ignore it. The check reports the
  trust status itself.

## `nix.build`

- `printOutPaths` runs `nix build --print-out-paths` without `--json` and
  returns the store paths as a string array, so it no longer fails JSON
  parsing.
- Builds always pass `--no-link`: the server has no user-facing working
  directory, so a `result` symlink would only pollute the process cwd. The
  `noLink` parameter is accepted for compatibility and is always implied.
- Local paths (`.`, `/`, or an existing path) are resolved to `path:` URLs;
  `outputs` use flake installable syntax (`installable^output`).

## `nix.develop`

- Runs `nix develop <flake> --command <argv...>` as an argv array; the
  command tokens are never shell-interpolated (`$(...)` is passed literally).
  There is no TTY, no interactive input, and stdin is closed.
- `command` is required and must contain at least one non-empty token;
  `flake` is trimmed and must be non-empty; `timeoutMs` is an integer between
  1000 and 3600000 (default 600000). `--system` is passed only when
  `system` is provided.
- A local flake reference that resolves to a directory (`.`, `/tmp/proj`,
  `./proj#devShell`) runs with that directory as the working directory, and
  nix receives the same resolved absolute path (never the original relative
  string, which nix would resolve a second time against the new cwd);
  remote references (`github:user/repo`) and registry names (`nixpkgs`)
  inherit the server working directory.
- The result is structured: `{ exitCode, stdout, stderr, signal?, timedOut,
  durationMs }`. A non-zero exit code is data, not a tool error. On timeout
  the process group is killed and the tool returns `timedOut: true` with
  `exitCode: null` and the partial output.
- Classified `high-risk` (like `nix.run`): it runs arbitrary commands in the
  devShell environment, so it needs explicit user intent and an admin REST
  access level.

## devenv tools

- `nix.devenv.generate` writes `devenv.yaml` (`version: 1` only) and a matching
  `devenv.nix`. devenv 2.x refuses to run without `devenv.nix`, and only
  `packages` from `devenv.yaml` is applied: `languages`, `env` and `services`
  are Nix options, so the generator emits language enables
  (`languages.python.enable`), packages (`pkgs.poetry`; `python312Packages.poetry`
  no longer exists in nixpkgs),
  services (`services.postgres.enable`) and environment variables there.
  Verified against devenv 2.4 (`devenv shell`, `devenv eval`).
- `nix.devenv.export` no longer calls the non-existent `devenv export`
  subcommand. It generates CI files locally (no devenv binary): `github-actions`
  (default) and `gitlab-ci`. Devenv 2.x has no Docker Compose export, so
  `docker-compose` is rejected with an explicit error pointing to
  `nix.devenv.up` / `devenv processes`. The generated workflows are starting
  points (`devenv test`), not full service orchestration.
- `nix.devenv.up` forwards selected processes positionally
  (`devenv up postgres redis`); devenv 2.x has no `--service` flag.
- `nix.devenv.up`, `nix.devenv.shell` and `nix.devenv.export` reject a project
  without `devenv.nix` with an explicit error instead of a raw devenv failure.
- The devenv tools still require the `devenv` binary (except export) and a
  project that evaluates; the package does not bundle devenv.

## direnv tools

- `nix.direnv.generate` returns `.envrc` content (`use flake` by default,
  `use devenv` with `mode: "devenv"`) and writes it only with `write: true`.
  The write is confined to `projectDir`: `..` segments are rejected and an
  `.envrc` symlink that resolves outside the directory is refused. An existing
  `.envrc` is not overwritten unless `force: true`, which first copies it to
  `.envrc.bak`.
- The write itself is hardened as far as Node allows: the non-force branch uses
  exclusive creation (`O_CREAT|O_EXCL`), so a concurrent create fails with the
  "pass force" error instead of being truncated; the final component is opened
  with `O_NOFOLLOW` (never through a symlink), for `.envrc` and for the
  `.envrc.bak` write; and the project directory is re-opened immediately
  before each write to compare its device/inode identity with the identity
  captured after validation, so a directory swapped for a symlink to another
  directory is refused. Residual limit: Node has no `openat`-style directory
  anchoring, so a local attacker who can write to `projectDir` could still swap
  an ancestor component between the check and the syscall. The confinement is
  best-effort, not absolute.
- `nix.direnv.status` reads the trust state from `direnv status` output without
  executing `.envrc`. direnv's allow status is an enum: `0` = allowed,
  `1` = not allowed, `2` = denied; only `0` is reported as allowed, and an
  unrecognized number is reported as not allowed with the value in
  `allowedSource`. Boolean values from forks are honored. `foundRC: null`
  produces no trust conclusion (`allowed: null`), and the text fallback accepts
  both `Found RC allowed true|false` and the numeric form.
- It never runs `direnv allow`: allowing an `.envrc` executes shell code, so
  trusting it is the user's decision. The tool output says so.
- `nix.direnv.status` is read-only. It reports whether direnv is on `PATH`
  and its version, whether `projectDir/.envrc` exists, and whether it appears
  allowed by reading `direnv status --json` (falling back to the text output of
  `direnv status`). It never executes `.envrc` content. When direnv is missing
  it returns `installed: false` with an actionable hint instead of an error.
- `use flake` / `use devenv` rely on direnv plus nix-direnv (or devenv's own
  direnv support) to cache devShell loads.
- `nix.direnvExec` (default `false`) makes `NixExecutor` run commands through
  `direnv exec <dir> <argv...>` when the command cwd has an `.envrc`; the
  command stays an argv array, never a shell. The DIR argument is absolute even
  when the command cwd is relative (direnv would otherwise resolve it against
  the child cwd twice), while the child keeps running in the original cwd. If
  direnv is missing while enabled it fails with an actionable
  `DIRENV_NOT_FOUND` error. With the default, command behavior is unchanged.

## `ci-pipeline`

- The pipeline builds the Nix expression with a Nix list
  (`systems = [ "x86_64-linux" "aarch64-linux" ];`) through a new
  `{{#nixList}}` interpolation instead of `{{#json}}`, which emitted JSON
  commas. `{{#json}}` remains for JSON documents (for example `update-flake`
  inputs) and is unchanged.
