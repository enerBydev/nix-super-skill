# Contributing

Read [the GitFlow branch policy](docs/public/branching.md) before choosing a PR base. Routine work targets `develop`; only release, hotfix, Release Please, and Dependabot security branches target `main`.

## Setup

```bash
git clone --recurse-submodules https://github.com/enerBydev/nix-super-skill.git
cd nix-super-skill
npm ci
```

The private `docs/internal` submodule is optional and is not required for public development.

## Local verification

```bash
npm run verify
npm run test:policies
```

Use Node.js 22.15 or newer. CI also checks Node.js 24 compatibility. Nix is required for integration, E2E, benchmarks, and the full coverage gate.

## Pull requests

- Use a descriptive Conventional Commit title; scopes and `!` breaking-change markers are supported.
- Keep each PR focused and link the issue it resolves.
- Describe test evidence and remaining limitations; never claim unverified deployment or publication.
- Resolve review conversations and keep the PR current with its base.
- Use squash for routine work and merge commits only for the GitFlow promotion/back-merge cases documented above.

Do not commit credentials, private internal documentation, generated coverage, `node_modules`, or build output. Do not run `npm audit fix --force`; dependency upgrades require reviewed changes. Dependabot version updates target `develop`; security updates may target `main` and follow the hotfix/back-merge lifecycle.
