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

## Conventional Commits

Use PR titles such as:

- `feat: add persistent knowledge index`
- `fix: preserve Nix diagnostics`
- `docs: describe release automation`
- `ci: require package smoke tests`
- `chore: remove unused dependencies`

Release PRs use `chore(release): <version>`. The initial configuration proposes `0.1.0`; subsequent versions are derived from commit types.

## Required checks and review

`main` is protected with required CI checks, one approving review, resolved conversations, linear history, and squash merges. Direct pushes and force-pushes are disabled after the initial repository migration.

## Secrets

- `NPM_TOKEN` — npm publication.
- `RELEASE_PLEASE_TOKEN` — recommended PAT with `repo` and `workflow` scopes so release PRs trigger their own CI checks. `GITHUB_TOKEN` is the fallback, but GitHub may suppress CI on bot-created PRs.
- `OPENCODE_TOKEN` — only needed for a later manual OpenCode Registry publication.

The npm release workflow always runs the full verification suite on the tag, even if a release PR has no checks. OpenCode Registry publication remains manual until its token and the npm/GitHub release flow are verified.
