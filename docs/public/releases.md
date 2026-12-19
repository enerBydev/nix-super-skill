# Release Process

Releases are proposed by **Release Please** from **Conventional Commits**. No package is published from a normal push to `main`.

Before cutting a release, use the [next release preparation checklist](./release-preparation.md) for version policy, QA staging, promotion, OIDC publication, post-publish checks, back-merge, and recovery.

## Flow

1. Routine PRs integrate into `develop` with Conventional Commit titles and required checks.
2. A stabilized `release/X.Y.Z` branch is promoted to `main` with a merge commit; hotfixes use `hotfix/*` instead. See [the branch policy](./branching.md).
3. When CI on `main` succeeds, Release Please creates or updates a release PR containing the version bump and `CHANGELOG.md` proposal.
4. A reviewer checks that release PR separately and merges it when a version is intended.
5. Release Please creates the version tag and GitHub Release on `main`.
6. The tag triggers **Publish npm Release**, which verifies the tag/version match, installs Nix, runs `npm run verify`, and only then runs `npm publish`.
7. The workflow checks that npm serves the published version.
8. After a stable GitHub Release, **Sync Main to Develop** creates a reviewed back-merge PR. It validates that the tag belongs to `main` and skips an already synchronized release. A merge conflict fails visibly and must be resolved manually in a new `sync/main-to-develop-*` branch.

Release Please creates the GitHub Release; the npm workflow deliberately does not create a second one.

## Current npm bootstrap status

GitHub Releases `v0.1.0` and `v0.2.0` and their npm versions are published. The initial `v0.1.0` bootstrap used interactive authentication; `v0.2.0` was subsequently published through Trusted Publishing/OIDC with provenance. `NPM_PUBLISH_ENABLED` still controls whether future publication steps run.

## Conventional Commits

Use PR titles such as:

- `feat: add persistent knowledge index`
- `fix: preserve Nix diagnostics`
- `docs: describe release automation`
- `ci: require package smoke tests`
- `chore: remove unused dependencies`

Release PRs use `chore(release): <version>`. Versions are derived from commit types; the one-time `release-as` pin was removed after `v0.1.0`. While the package is pre-1.0, breaking changes bump the minor version rather than producing an unreviewed 1.0 milestone. Changelog sections are explicitly configured for features, fixes, performance, documentation, refactoring, tests, build, CI, and maintenance.

## Required checks and review

`main` and `develop` are protected with required CI checks, Dependency Review, Branch Policy, and resolved conversations. Routine PRs use squash merges; GitFlow release, hotfix, and back-merge PRs may use merge commits. This solo-maintainer repository requires manual PR review but zero additional approvals, since the author cannot approve their own PR. Direct pushes and force-pushes are disabled.

## npm publication switch

`NPM_PUBLISH_ENABLED` is a repository variable and is disabled by default. A shell preflight accepts only the exact lowercase value `true`; npm CLI installation, publication, and registry verification also require that `verify_only` is not enabled. An absent variable also means publication is disabled. Keep it `false` until the initial package bootstrap and Trusted Publishing are configured; this allows a GitHub Release without npm side effects.

## Secrets

- Trusted Publishing/OIDC — after the initial npm bootstrap, publication uses `--provenance` without a long-lived npm token or OTP. Link `enerBydev/nix-super-skill` and `.github/workflows/release.yml` in npm's trusted publisher settings.
- `NPM_TOKEN` — legacy fallback only; not used by the OIDC workflow.
- `RELEASE_PLEASE_TOKEN` — recommended PAT with `repo` and `workflow` scopes so release PRs trigger their own CI checks. `GITHUB_TOKEN` is the fallback, but GitHub may suppress CI on bot-created PRs.
- `OPENCODE_TOKEN` — not used: OpenCode Registry publication is out of scope (the V1 registry workflow was retired, and OpenCode V2 is supported through npm).

The npm release workflow always runs the full verification suite on the tag, even if a release PR has no checks. Manual recovery checks out the exact requested tag and requires checkout, tag, and package version to agree. When publication is enabled, the CLI installs into the runner-writable `$RUNNER_TEMP/npm-cli` prefix rather than a privileged global path, and registry verification allows up to 15 minutes for propagation. A manual `verify_only=true` run stops before installing publishing tools or calling npm, allowing a release rehearsal without publication. OpenCode Registry publication is out of scope: the V1 workflow was retired and OpenCode V2 is supported through npm.
