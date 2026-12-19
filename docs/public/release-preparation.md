# Next Release Preparation (from `develop`)

Status: **prepared, not executed** (2026-12-18). This document is the working
checklist for the next release after `v0.7.0`. It does not bump versions, create
tags or GitHub Releases, publish packages, or merge anything.

## Verified baseline

| Item | Value | How it was verified |
|------|-------|---------------------|
| npm `latest` | `0.7.0` | `npm view nix-super-skill version` |
| GitHub Release | `v0.7.0` (stable, latest) | `gh release list` |
| `v0.7.0` tag commit | `0d1dbbb` (`chore(release): 0.7.0 (#155)`) | `git rev-parse v0.7.0^{commit}` |
| `main` | `0d1dbbb` | `git log -1 origin/main` |
| `develop` | `456ff21` (`feat(claude): install command files, strict JSON and opt-in prompt hook (#191)`) | `git log -1 origin/develop` |
| `main..develop` | 12 commits, merge-base `0d1dbbb` | `git rev-list --count origin/main..origin/develop` |
| Version metadata | `0.7.0` in `package.json`, `package-lock.json`, `.release-please-manifest.json`, `.opencode/skill/nix-super-skill/skill.yaml` | Direct inspection |
| `NPM_PUBLISH_ENABLED` | `true` | `gh variable list` |

`main` is an ancestor of `develop` (the merge-base is `main` itself), so
promotion carries no divergent history.

The 12 commits in `main..develop`:

```text
456ff21 feat(claude): install command files, strict JSON and opt-in prompt hook (#191)
f473652 feat(install): add Gemini host support (unverified) (#183)
8503f30 test(mining): wait for search start instead of a fixed sleep (#188)
76f74b1 fix(tools): drop unregistered nix.flake.lock duplicate (#186)
a2b9361 test(host): add deterministic OpenCode activation proof (#181)
3478a38 feat(direnv): generate .envrc and optional direnv exec (#179)
7386dd1 feat(mcp): register nix-workflow prompt and skill resources (#162) (#178)
2641932 feat(install): register plugin and instruction blocks (#174)
86fc4d2 feat(plugin): OpenCode V2 activation plugin entry (#161)
26fd7af feat(activation): tool-first SKILL.md and MCP instructions (#160)
534d9d4 Merge pull request #156 from enerBydev/sync/main-to-develop-v0-7-0
fa21636 chore: merge main into develop after v0.7.0
```

## Version policy

Release Please uses the Node strategy with `bump-minor-pre-major: true`,
`include-v-in-tag: true` and the PR title pattern `chore(release): ${version}`
(see `release-please-config.json`).

| Commits since the last tag | Result while `< 1.0.0` |
|---------------------------|-----------------------|
| Only `fix`, `docs`, `test`, `chore`, `ci`, `build`, `refactor`, `perf` | Patch (`0.7.x`) |
| At least one `feat` | Minor (`0.8.0`) |
| `!` or `BREAKING CHANGE:` | Minor (not `1.0.0`) |

`main..develop` contains **7 `feat` commits**, 1 `fix`, 2 `test`, and 2
merge/maintenance commits, with **no breaking-change markers**. The next
release from `develop` is therefore **`0.8.0`** (a MINOR bump), not `0.7.1`.

Consequences:

- `release/0.8.0` is only the intended version in the branch name; Release
  Please remains authoritative for the final version and changelog.
- Do not hand-edit `package.json`, `package-lock.json`,
  `.release-please-manifest.json`, `.opencode/skill/nix-super-skill/skill.yaml`
  or `CHANGELOG.md`. Release Please owns them.
- Never reuse a published version.

## Promotion flow

The branch policy in [branching.md](./branching.md) enforces:

1. `release/0.8.0` is cut from `develop`.
2. Optional QA runs on a temporary `staging/0.8.0`, which is created from the
   release branch, accepts only the matching `release/0.8.0` as a PR source,
   has no publication rights, and is deleted afterwards.
3. `release/0.8.0` is promoted to `main` with a **merge commit** (never squash
   or rebase). `main` requires up-to-date branches (`strict` status checks), so
   the promotion PR must be updated against its base before merging
   (`gh pr update-branch <PR>` or a merge of `main` into the release branch).
4. After CI on `main` succeeds, Release Please opens (or updates) the release
   PR against `main`.
5. Merging the release PR creates tag `v0.8.0` and the GitHub Release.
6. The tag push starts `release.yml`, which verifies the tag/version match, runs
   `npm run verify`, and publishes to npm with Trusted Publishing (OIDC) and
   `--provenance`.
7. After the stable GitHub Release, `sync-main-to-develop.yml` opens the
   `main -> develop` back-merge PR, which is merged with a merge commit.

## Publication gate

`NPM_PUBLISH_ENABLED` is currently `true` in the repository variables, so **any
`v*` tag publishes automatically**: merging the Release Please PR IS the publish
approval. If a second approval is wanted, set the variable to `false` before the
merge (an absent variable also means disabled), or rehearse with
`workflow_dispatch` and `verify_only: true` first.

## Known follow-ups

Open at the time of writing; not release blockers unless the release notes say
so:

- **#184** - MCP startup latency: answer `initialize` before the heavy skill
  context is built. Claude Code took 36-52 s to start the server on the loaded
  validation host, above its 30 s default `MCP_TIMEOUT`.
- **#185** - add a repeatable Claude Code host check to the matrix.

## OpenCode Registry

Out of scope for this release. The V1 OpenCode Registry publish workflow
(`opencode-ai@1.19.6`, `opencode skill publish`) was retired: it was
manual-only, required an `OPENCODE_TOKEN` secret that is not configured, and
OpenCode V2 is now supported through npm. `OPENCODE_TOKEN` is therefore not a
release prerequisite.

## Checklist

### 0. Preconditions

- [ ] Re-run the baseline commands above and confirm `develop` is still
      `456ff21` (or record the new tip and recompute the version).
- [ ] No other open PR targets `develop` for this release.
- [ ] Decide the `NPM_PUBLISH_ENABLED` policy (see Publication gate).
- [ ] Confirm npm Trusted Publisher settings: `enerBydev/nix-super-skill` is
      linked to workflow file `release.yml` and to no GitHub environment (the
      workflow defines none). This cannot be verified from the repository.

### 1. Cut the release branch

```bash
git fetch origin --tags
git switch -c release/0.8.0 origin/develop
git push -u origin release/0.8.0
```

- [ ] Freeze `develop` for this release; stabilization fixes go to
      `release/0.8.0` through conventional PRs.
- [ ] Do not add features on the release branch.

### 2. QA staging

`staging/0.8.0` is temporary, has no publication rights, and is deleted after
QA.

```bash
git switch -c staging/0.8.0 origin/release/0.8.0
git push -u origin staging/0.8.0
# CI triggers on the push; alternatively:
gh workflow run ci.yml --ref staging/0.8.0
gh run list --workflow ci.yml --branch staging/0.8.0 --limit 1
```

- [ ] All required checks pass on `staging/0.8.0` (the same 12 contexts that
      protect `main`: Conventional Commit, Lint & TypeCheck, Integration Tests,
      E2E Tests, Benchmark Tests, Branch Policy, Review Dependencies,
      Unit Tests (Node 22/24), Coverage Gate and Build (Node 22/24)).
- [ ] Delete staging when green:

```bash
git push origin --delete staging/0.8.0
git branch -d staging/0.8.0
```

### 3. Local verification on the release branch

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run verify
npm run test:policies
npm run test:package
npm run check:hosts                    # deterministic host matrix, no LLM
actionlint .github/workflows/*.yml     # when workflows changed
uvx zizmor --format plain .github/workflows
```

`npm run verify` is the gate (build, lint, typecheck, coverage, policies,
package smoke). `check:hosts` skips host CLIs that are not installed; its
summary on the development machine is recorded in
[host-support.md](./host-support.md).

### 4. Promote to `main` with a merge commit

```bash
gh pr create --base main --head release/0.8.0 \
  --title "chore(release): promote 0.8.0" \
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
gh pr list --base main --state open
gh pr diff <release-pr>
```

Review the release PR as an independent decision:

- [ ] Title is `chore(release): 0.8.0`.
- [ ] `package.json`, `package-lock.json`, `.release-please-manifest.json`, and
      `.opencode/skill/nix-super-skill/skill.yaml` all say `0.8.0`.
- [ ] `CHANGELOG.md` covers the 7 features, the fix and the 2 tests, with no
      duplicated entries.
- [ ] No source-code changes are hidden in the release PR.
- [ ] Merge with squash:

```bash
gh pr merge <release-pr> --squash
```

Merging this PR creates tag `v0.8.0` and the GitHub Release on `main`.

### 6. OIDC publication

The tag push starts `release.yml` (`id-token: write`, npm CLI `11.21.3`,
`--provenance`). With `NPM_PUBLISH_ENABLED=true` no further action is needed; if
it is `false`, rehearse first and then publish:

```bash
gh workflow run release.yml --ref main \
  -f release_tag=v0.8.0 -f verify_only=true
gh run watch <rehearsal-run-id>

gh variable set NPM_PUBLISH_ENABLED --body true
gh workflow run release.yml --ref main \
  -f release_tag=v0.8.0 -f verify_only=false
gh run watch <publish-run-id>
```

- [ ] Rehearsal log ends with `Verified v0.8.0 without publishing`.
- [ ] Publish log executes the npm CLI verification, `npm publish`, and
      `Verified nix-super-skill@0.8.0`.
- [ ] Provenance was accepted by npm/Sigstore.
- [ ] Set `NPM_PUBLISH_ENABLED` back to `false` afterwards if it was enabled
      only for this release.

### 7. Post-publish artifact checks

```bash
npm view nix-super-skill@0.8.0 version dist.integrity dist.tarball
npm view nix-super-skill dist-tags --json          # latest must be 0.8.0
npm view nix-super-skill@0.8.0 dist.attestations --json
npx --yes nix-super-skill@0.8.0 --help             # must list mcp and rest

tmp="$(mktemp -d)" && cd "$tmp"
npm init -y >/dev/null
npm pack nix-super-skill@0.8.0
tar -xOf nix-super-skill-0.8.0.tgz \
  package/.opencode/skill/nix-super-skill/skill.yaml | grep -E '^(name|version):'
npm install --ignore-scripts nix-super-skill@0.8.0
npm audit signatures
```

GitHub side:

```bash
gh release view v0.8.0 \
  --json tagName,targetCommitish,isDraft,isPrerelease,publishedAt,url
git rev-parse v0.8.0^{commit}
git merge-base --is-ancestor v0.8.0 origin/main && echo "tag is on main"
```

- [ ] `latest` points at `0.8.0`, tarball integrity is recorded, and the
      provenance attestation is present.
- [ ] Installed `skill.yaml` reports `version: 0.8.0` and `USAGE.md` exists.
- [ ] CLI and package exports work from a clean consumer.
- [ ] GitHub Release `v0.8.0` is stable, not a draft, and its tag is in `main`.

### 8. Back-merge `main -> develop`

`sync-main-to-develop.yml` runs on the published stable release and opens a PR.

```bash
gh pr list --base develop --head sync/main-to-develop-v0-8-0
gh pr checks <PR> --watch
gh pr merge <PR> --merge
git fetch origin --tags
git merge-base --is-ancestor v0.8.0 origin/develop && echo "develop contains v0.8.0"
```

- [ ] Merge with a merge commit, not squash.
- [ ] If the merge conflicts, resolve it in a new `sync/main-to-develop-*`
      branch and open a PR to `develop`; never force-push.

### 9. Rollback and recovery

| Failure point | Action |
|---------------|--------|
| Wrong version in the release PR, before merge | Close/update the PR; fix commits on `release/0.8.0` or `develop`; let Release Please recompute |
| Tag created, verification failed before `npm publish` | Fix workflow/infrastructure issues and rerun the same tag only after a green `verify_only`; if the artifact itself is wrong, do not move the tag |
| `npm publish` failed, version not in registry | Correct the cause, rerun `release.yml` with `release_tag=v0.8.0`; confirm the version is still absent first |
| Published, registry readback timed out | Do not republish; the workflow already retries for 15 minutes. Verify `npm view nix-super-skill@0.8.0 version` manually |
| Published but the package is broken | Do not unpublish. `npm deprecate nix-super-skill@0.8.0 "<reason>"` and prepare a corrective patch through Release Please |
| Release PR merged by mistake | Treat `0.8.0` as consumed; do not reuse it. The back-merge is a no-op when `develop` already contains the tag |
| Back-merge conflict | Manual `sync/main-to-develop-*` branch and PR; no force-push |

## Evidence commands run for this document

```text
npm view nix-super-skill version                -> 0.7.0
gh release list                                -> v0.7.0 latest
git rev-parse v0.7.0^{commit}                    -> 0d1dbbb
git log -1 origin/main                         -> 0d1dbbb
git log -1 origin/develop                      -> 456ff21
git rev-list --count origin/main..origin/develop -> 12
git log --format=%s origin/main..origin/develop -> 7 feat, 1 fix, 2 test, 2 merge/chore, no breaking markers
gh api .../branches/main/protection             -> strict: true (branch must be up to date)
gh variable list                               -> NPM_PUBLISH_ENABLED=true
gh secret list                                 -> NPM_TOKEN, RELEASE_PLEASE_TOKEN (no OPENCODE_TOKEN)
gh api .../branches/main/protection             -> 12 required status contexts
```