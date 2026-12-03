## Summary

<!-- What changed and why? Link the issue with Closes #123 when applicable. -->

## Branch policy

- Base branch: `develop` / `release/X.Y.Z` / `staging/X.Y.Z` / `main`
- Source branch: `feature/*` / other:
- [ ] The source and destination are allowed by `docs/public/branching.md`.
- [ ] The PR title follows Conventional Commits.

## Verification

- [ ] `npm run verify` passed locally, or the reason for not running it is explained below.
- [ ] `npm run test:policies` passed.
- [ ] New behavior has executable tests and no unexplained skipped tests.
- [ ] Workflow changes pass YAML parsing, actionlint, and zizmor when applicable.

Evidence:

```text
Paste concise results or link the relevant CI run.
```

## Documentation and impact

- [ ] User-facing documentation is updated where needed.
- [ ] Security, compatibility, and migration impacts are described.
- [ ] No credentials or private internal documentation are included.
- [ ] This PR does not merge Release Please, create a tag, or publish a package by itself.

## GitFlow follow-up

- [ ] Release/hotfix back-merge and temporary staging cleanup are addressed, or not applicable.

## Reviewer notes

<!-- Risks, commands to reproduce, screenshots, and anything intentionally deferred. -->
