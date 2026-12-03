# GitFlow and Branch Policy

This repository uses traditional GitFlow. `main` is the production/release branch and `develop` is the integration branch. Release Please runs only after successful CI on `main`; integration branches never create version tags or publish packages.

## Branch topology

```text
feature/*, fix/*, docs/*, ci/*, test/*, ... → develop
develop → release/X.Y.Z → main
release/X.Y.Z → staging/X.Y.Z (temporary QA only)
main → hotfix/* → main
main (after a GitHub Release) → sync/main-to-develop-* → develop
```

Routine PRs use squash merges. Use merge commits for `release/* → main`, `hotfix/* → main`, and post-release back-merges so GitFlow topology remains visible. Rebase merges are disabled on protected branches.

## Enforced source and destination rules

| PR base | Accepted source branches |
|---------|--------------------------|
| `develop` | `feature/*`, `fix/*`, `docs/*`, `style/*`, `refactor/*`, `perf/*`, `test/*`, `build/*`, `ci/*`, `chore/*`, `experiment/*`, Dependabot, and `sync/main-to-develop-*` |
| `release/X.Y.Z` | Conventional stabilization branches such as `fix/*`, `docs/*`, and `test/*` |
| `staging/X.Y.Z` | Only the matching `release/X.Y.Z` |
| `main` | `release/X.Y.Z`, `hotfix/*`, Release Please branches, and Dependabot security branches |

Examples rejected by CI include `feature/* → main`, `develop → main`, `release/* → develop`, and `staging/* → main`. Release versions use `X.Y.Z`, optionally with a SemVer pre-release/build suffix.

## Routine development

1. Update `develop` and create a short-lived work branch.
2. Open a PR to `develop` with a Conventional Commit title.
3. Pass CI, Dependency Review, Branch Policy, and review conversations.
4. Squash merge and delete the work branch.

```bash
git switch develop
git pull --ff-only origin develop
git switch -c feature/short-description
```

Do not rebase shared protected branches. Update a work branch from its base before merging when required by the up-to-date check.

## Release candidate

1. Create `release/X.Y.Z` from `develop`. The branch name records the intended version; Release Please remains authoritative for the final version.
2. Stabilization changes enter the release branch through small PRs.
3. For optional QA, create matching `staging/X.Y.Z` from the release branch. It runs CI but has no publishing permissions and is deleted after QA.
4. Open `release/X.Y.Z → main` and merge with a merge commit after all checks and QA pass.
5. CI on `main` triggers Release Please. Review its version/changelog PR separately.
6. Merging the Release Please PR creates the `v*` tag and GitHub Release. Package publication remains paused until explicitly resumed.
7. After a stable GitHub Release, **Sync Main to Develop** validates the tag and opens a back-merge PR. Merge it with a merge commit after required checks. If automatic merging conflicts, resolve it manually in a new `sync/main-to-develop-*` branch; never force-push either permanent branch.

Do not merge a Release Please PR merely to finish a code-promotion PR. Versioning and publication are separate review decisions.

## Hotfix

1. Create `hotfix/short-description` from `main`.
2. Open a PR directly to `main`; CI and review requirements remain mandatory.
3. Merge with a merge commit.
4. Review the Release Please patch release separately.
5. After the GitHub Release, complete the `main → develop` back-merge so the fix is not lost in the next release.

An urgent fix never bypasses CI or branch protection. If package publication is paused, a hotfix can reach `main` without publishing a package.

## Permanent branch protections

`main` and `develop` require current checks, PRs, resolved conversations, and administrator enforcement. Force pushes and deletion are disabled. Temporary release, hotfix, and staging branches do not create tags or publish artifacts by themselves.
