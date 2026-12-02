# Release Process

Releases are proposed by **Release Please** from **Conventional Commits**. No package is published from a normal push to `main`.

## Flow

1. A PR with a Conventional Commit title passes all required CI checks and receives review.
2. Merging to `main` triggers CI again.
3. When CI on `main` succeeds, Release Please creates or updates a release PR containing the version bump and `CHANGELOG.md` proposal.
4. A reviewer checks the release PR and merges it.
5. Release Please creates the version tag and GitHub Release.
6. The tag triggers **Publish npm Release**, which verifies the tag/version match, installs Nix, runs `npm run verify`, and only then runs `npm publish`.
7. The workflow checks that npm serves the published version.

Release Please creates the GitHub Release; the npm workflow deliberately does not create a second one.

## Current npm bootstrap status

GitHub Release `v0.1.0` exists, but npm publication is intentionally paused. The package does not exist in the npm registry yet, and the first publish requires an interactive OTP. After that one-time bootstrap, configure Trusted Publishing and verify the automated tag workflow before announcing npm availability.

## Conventional Commits

Use PR titles such as:

- `feat: add persistent knowledge index`
- `fix: preserve Nix diagnostics`
- `docs: describe release automation`
- `ci: require package smoke tests`
- `chore: remove unused dependencies`

Release PRs use `chore(release): <version>`. Versions are derived from commit types; the one-time `release-as` pin was removed after `v0.1.0`.

## Required checks and review

`main` is protected with required CI checks, resolved conversations, linear history, and squash merges. This solo-maintainer repository requires manual PR review but zero additional approvals, since the author cannot approve their own PR. Direct pushes and force-pushes are disabled after the initial repository migration.

## Secrets

- Trusted Publishing/OIDC — after the initial npm bootstrap, publication uses `--provenance` without a long-lived npm token or OTP. Link `enerBydev/nix-super-skill` and `.github/workflows/release.yml` in npm's trusted publisher settings.
- `NPM_TOKEN` — legacy fallback only; not used by the OIDC workflow.
- `RELEASE_PLEASE_TOKEN` — recommended PAT with `repo` and `workflow` scopes so release PRs trigger their own CI checks. `GITHUB_TOKEN` is the fallback, but GitHub may suppress CI on bot-created PRs.
- `OPENCODE_TOKEN` — only needed for a later manual OpenCode Registry publication.

The npm release workflow always runs the full verification suite on the tag, even if a release PR has no checks. OpenCode Registry publication remains manual until its token and the npm/GitHub release flow are verified.
