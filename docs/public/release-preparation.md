# Next Release Preparation (from `develop`)

Status: **prepared, not executed** (2026-12-08). This document is the working
checklist for the next release after `v0.2.3`. It does not bump versions, create
tags or GitHub Releases, publish packages, or merge anything.

Issue: [#80](https://github.com/enerBydev/nix-super-skill/issues/80).

## Verified baseline

| Item | Value | How it was verified |
|------|-------|---------------------|
| npm `latest` | `0.2.3` | Issue facts; npm registry is the external source of truth |
| GitHub Release | `v0.2.3` (stable, latest) | `gh release list` |
| `v0.2.3` tag commit | `1c0b377` (`chore(release): 0.2.3 (#59)`) | `git rev-parse v0.2.3^{commit}` |
| `main` | `088758d` (`fix: use the verified npm CLI for trusted publishing (#66)`) | `git log origin/main` |
| `develop` | `7b655ac` (`test: measure steady-state tool latency (#75)`) | `git log origin/develop` |
| `main..develop` | 16 commits, merge-base `088758d` | `git rev-list --count origin/main..origin/develop` |
| Version metadata | `0.2.3` in `package.json`, `package-lock.json`, `.release-please-manifest.json`, `.opencode/skill/nix-super-skill/skill.yaml` | Direct inspection |
| Open Release Please PR | #67, `chore(release): 0.2.4`, base `main` | `gh pr view 67` |

`main` is an ancestor of `develop`, so promotion carries no divergent history.

## Version policy

Release Please uses the Node strategy with `bump-minor-pre-major: true`.

| Commits since the last tag | Result while `< 1.0.0` |
|---------------------------|-----------------------|
| Only `fix`, `docs`, `test`, `chore`, `ci`, `build`, `refactor`, `perf` | Patch (`0.2.x`) |
| At least one `feat` | Minor (`0.3.0`) |
| `!` or `BREAKING CHANGE:` | Minor (not `1.0.0`) |

`main..develop` contains **7 `feat` commits**, 1 `fix`, 2 `docs`, 2 `test`, and
merge/maintenance commits, with **no breaking-change markers**. The next release
from `develop` is therefore **`0.3.0`**, not `0.2.4`.

Consequences:

- PR #67 (`0.2.4`) only covers the Trusted Publishing fix already on `main`. It
  contains none of the `develop` work and is stale for this release.
- Do **not** merge #67 before promoting `develop`. Merging it would publish an
  immutable `0.2.4` containing only that fix and leave all `develop` features for
  a later release.
- After promotion, Release Please is expected to update the same PR branch to
  `chore(release): 0.3.0`. If it does not, close #67 and let Release Please
  recreate it from the next successful `main` CI run.
- Never hand-edit versions or reuse a published version; Release Please owns
  `package.json`, `package-lock.json`, `.release-please-manifest.json`,
  `skill.yaml`, and `CHANGELOG.md`.

## Changelog review draft

This is the expected content for review. Release Please generates the real
entry; do not commit this draft into `CHANGELOG.md` by hand.

```markdown
## [0.3.0](https://github.com/enerBydev/nix-super-skill/compare/v0.2.3...v0.3.0) (YYYY-MM-DD)

### Features

* expose pipeline parameter contracts (#55) (d5e1e96)
* add mining provenance and sync foundations (#64) (531b80f)
* add bounded GitHub source miner (#65) (dd58568)
* add nixpkgs metadata source miner (#69) (2b6e9b4)
* index mined documents with provenance (#70) (2b14f34)
* implement embedded SQLite graph backend (#71) (7d95724)
* fuse graph and vector rankings (#72) (e851dab)

### Bug Fixes

* use the verified npm CLI for trusted publishing (#66) (088758d)
* lock vector store writes across processes (#73) (93c480)

### Documentation

* document real host integration status (#61) (ae69b43)
* update internal documentation pointer (#74) (ff4b964)

### Tests

* cover updater failure and recovery e2e (#62) (13a696a)
* measure steady-state tool latency (#75) (7b655ac)

### Maintenance

* merge main into develop after v0.2.3 (#60, #68) (23108b3, 6821f88)
```

Review notes:

- `088758d` (Trusted Publishing fix) is on `main` but not in `v0.2.3`; it must
  appear in `0.3.0` if #67 is not released separately.
- The seven features are user-visible; confirm none is accidentally omitted or
  duplicated by the squash merges.
- The two `test:` commits do not change shipped behavior; the docs commit only
  updates the private submodule pointer.
- If a `0.2.4` release is intentionally made first, its changelog entry stays
  separate and `0.3.0` must not repeat it.

## Release blockers and decisions (verified)

1. **Stale Release Please PR #67.** It proposes `0.2.4`, is 1 commit ahead of
   `main`, and contains none of the 16 `develop` commits. Merge it only as a
   separate, intentional patch release; otherwise wait for the post-promotion
   update to `0.3.0`.
2. **`NPM_PUBLISH_ENABLED` is currently `true`** (repository variable, set
   2026-12-05). Any new `v*` tag will publish automatically. Set it to `false`
   before the Release Please merge if a second approval is desired; otherwise
   accept that merging the release PR is also the publish approval.
3. **`OPENCODE_TOKEN` is not configured** (only `NPM_TOKEN` and
   `RELEASE_PLEASE_TOKEN` exist). `publish-opencode.yml` fails at its prerequisite
   check, so OpenCode Registry publication is out of scope for this release.
4. **No `release/0.3.0` or `staging/0.3.0` branch exists yet.** They are created
   by this checklist; this is a prerequisite, not a defect.
5. **npm Trusted Publisher settings cannot be verified from the repository.**
   Before publishing, confirm on npmjs.com that `enerBydev/nix-super-skill` is
   linked to workflow file `release.yml` (and to no GitHub environment, since the
   workflow defines none).
6. **Publication runs `npm run verify` twice** (the explicit step plus
   `prepublishOnly` inside `npm publish`). Expect a long job and do not cancel it.

No code-level blocker was found: lint, typecheck, policy tests, package smoke,
and `npm audit --audit-level=high` are clean on `7b655ac`.

## Checklist

### 0. Preconditions

- [ ] #67 is either closed or confirmed to be a separate `0.2.4` decision.
- [ ] `NPM_PUBLISH_ENABLED` is set intentionally (`false` for a gated publish).
- [ ] No other open PR targets `develop` for this release.
- [ ] `git fetch origin --tags` and confirm `develop` is still `7b655ac` (or record
      the new tip and re-run the checks below).
- [ ] npm Trusted Publisher preflight completed (blocker 5).

### 1. Cut the release branch

```bash
git fetch origin --tags
git switch -c release/0.3.0 origin/develop
git push -u origin release/0.3.0
```

- [ ] Freeze `develop` for this release; stabilization fixes go to
      `release/0.3.0` through conventional PRs.
- [ ] Do not add features on the release branch.

### 2. QA staging

`staging/X.Y.Z` is temporary, has no publication rights, and is deleted after
QA.

```bash
git switch -c staging/0.3.0 origin/release/0.3.0
git push -u origin staging/0.3.0
# CI triggers on the push; alternatively:
gh workflow run ci.yml --ref staging/0.3.0
gh run list --workflow ci.yml --branch staging/0.3.0 --limit 1
```

- [ ] All 12 required checks pass on `staging/0.3.0`.
- [ ] Review the benchmark run for flakiness after the latency stabilization.
- [ ] Delete staging when green:

```bash
git push origin --delete staging/0.3.0
git branch -d staging/0.3.0
```

### 3. Local verification on the release branch

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run verify
npm run test:policies
npm run test:package
actionlint .github/workflows/*.yml      # when workflows changed
uvx zizmor --format plain .github/workflows
```

Minimum evidence already collected on `7b655ac`:

| Command | Result |
|---------|--------|
| `ONNXRUNTIME_NODE_INSTALL=skip npm ci` | 371 packages, 0 vulnerabilities |
| `npm run lint` | Pass |
| `npm run typecheck` | Pass |
| `npm run test:policies` | 66/66 tests pass + structural config check |
| `npm run test:package` | Pass (`nix-super-skill-0.2.3.tgz`, 344 files) |
| `npm audit --audit-level=high` | 0 vulnerabilities |

`npm run verify` (build + coverage + all suites) remains the gate to run on the
release branch before promotion.

### 4. Promote to `main` with a merge commit

```bash
gh pr create --base main --head release/0.3.0 \
  --title "chore(release): promote 0.3.0" \
  --body-file /tmp/promotion-pr.md
gh pr checks <PR> --watch
gh pr merge <PR> --merge
```

- [ ] All required checks green, conversations resolved, branch up to date.
- [ ] Use a **merge commit**, never squash or rebase, for `release/* -> main`.
- [ ] Keep the release branch until the release and back-merge finish.

### 5. Release Please approval

The restricted `workflow_run` trigger starts Release Please after successful CI
on `main`.

```bash
gh run list --workflow release-please.yml --branch main --limit 3
gh pr view 67
gh pr diff 67
```

Review the release PR as an independent decision:

- [ ] Title is `chore(release): 0.3.0`.
- [ ] `package.json`, `package-lock.json`, `.release-please-manifest.json`, and
      `.opencode/skill/nix-super-skill/skill.yaml` all say `0.3.0`.
- [ ] `CHANGELOG.md` matches the review draft above (no missing features, no
      duplicated `0.2.4` entry).
- [ ] No source-code changes are hidden in the release PR.
- [ ] Merge with squash:

```bash
gh pr merge 67 --squash
```

Merging this PR creates tag `v0.3.0` and the GitHub Release on `main`.

### 6. OIDC publication

The tag push starts `release.yml` (`id-token: write`, npm CLI `11.21.3`,
`--provenance`).

If `NPM_PUBLISH_ENABLED=false`, rehearse first, then publish:

```bash
gh workflow run release.yml --ref main \
  -f release_tag=v0.3.0 -f verify_only=true
gh run list --workflow release.yml --limit 2
gh run watch <rehearsal-run-id>

gh variable set NPM_PUBLISH_ENABLED --body true
gh workflow run release.yml --ref main \
  -f release_tag=v0.3.0 -f verify_only=false
gh run watch <publish-run-id>
```

- [ ] Rehearsal log ends with `Verified v0.3.0 without publishing`.
- [ ] Publish log executes the npm CLI verification, `npm publish`, and
      `Verified nix-super-skill@0.3.0`.
- [ ] Provenance was accepted by npm/Sigstore.
- [ ] Set `NPM_PUBLISH_ENABLED` back to `false` after publishing if it was
      enabled only for this release.

### 7. Post-publish artifact checks

```bash
npm view nix-super-skill@0.3.0 version dist.integrity dist.tarball
npm view nix-super-skill dist-tags --json          # latest must be 0.3.0
npm view nix-super-skill@0.3.0 dist.attestations --json
npx --yes nix-super-skill@0.3.0 --help             # must list mcp and rest

tmp="$(mktemp -d)" && cd "$tmp"
npm init -y >/dev/null
npm pack nix-super-skill@0.3.0
tar -xOf nix-super-skill-0.3.0.tgz \
  package/.opencode/skill/nix-super-skill/skill.yaml | grep -E '^(name|version):'
npm install --ignore-scripts nix-super-skill@0.3.0
npm audit signatures
```

GitHub side:

```bash
gh release view v0.3.0 \
  --json tagName,targetCommitish,isDraft,isPrerelease,publishedAt,url
git rev-parse v0.3.0^{commit}
git merge-base --is-ancestor v0.3.0 origin/main && echo "tag is on main"
```

- [ ] `latest` points at `0.3.0`, tarball integrity is recorded, and the
      provenance attestation is present.
- [ ] Installed `skill.yaml` reports `version: 0.3.0` and `USAGE.md` exists.
- [ ] CLI and package exports work from a clean consumer.
- [ ] GitHub Release `v0.3.0` is stable, not a draft, and its tag is in `main`.

### 8. Back-merge `main -> develop`

`sync-main-to-develop.yml` runs on the published stable release and opens a PR.

```bash
gh pr list --base develop --head sync/main-to-develop-v0-3-0
gh pr checks <PR> --watch
gh pr merge <PR> --merge
git fetch origin --tags
git merge-base --is-ancestor v0.3.0 origin/develop && echo "develop contains v0.3.0"
```

- [ ] Merge with a merge commit, not squash.
- [ ] If the merge conflicts, resolve them in a new `sync/main-to-develop-*`
      branch and open a PR to `develop`; never force-push.

### 9. Rollback and recovery

| Failure point | Action |
|---------------|--------|
| Wrong version in the release PR, before merge | Close/update the PR; fix commits on `release/0.3.0` or `develop`; let Release Please recompute |
| Tag created, verification failed before `npm publish` | Fix workflow/infrastructure issues and rerun the same tag only after a green `verify_only`; if the artifact itself is wrong, do not move the tag |
| `npm publish` failed, version not in registry | Correct the cause, rerun `release.yml` with `release_tag=v0.3.0`; confirm the version is still absent first |
| Published, registry readback timed out | Do not republish; the workflow already retries for 15 minutes. Verify `npm view nix-super-skill@0.3.0 version` manually |
| Published but the package is broken | Do not unpublish. `npm deprecate nix-super-skill@0.3.0 "<reason>"` and prepare a corrective patch through Release Please |
| #67 merged by mistake as `0.2.4` | Treat `0.2.4` as consumed; do not reuse it. Promote `develop` and release `0.3.0` next; the back-merge is a no-op because `develop` already contains the tag |
| Back-merge conflict | Manual `sync/main-to-develop-*` branch and PR; no force-push |

## Evidence commands run for this document

```text
ONNXRUNTIME_NODE_INSTALL=skip npm ci     -> 371 packages, 0 vulnerabilities
npm run lint                            -> pass
npm run typecheck                       -> pass
npm run test:policies                   -> 66/66 pass, repository config passed
npm run test:package                    -> pass (nix-super-skill-0.2.3.tgz, 344 files)
npm audit --audit-level=high             -> 0 vulnerabilities
git rev-list --count origin/main..origin/develop -> 16
gh variable list                        -> NPM_PUBLISH_ENABLED=true
gh secret list                          -> NPM_TOKEN, RELEASE_PLEASE_TOKEN
gh pr view 67                           -> open, chore(release): 0.2.4, base main
```
