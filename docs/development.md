# Development and Verification

## Setup

Use Node.js 22.15 or newer; CI also tests Node.js 24 compatibility.

```bash
git clone --recurse-submodules https://github.com/enerBydev/nix-super-skill.git
cd nix-super-skill
npm ci
```

The internal submodule is optional for development and requires access to the private `nix-super-skill-docs` repository. To clone only public code and documentation, use `git clone` without `--recurse-submodules`.

## Verification

```bash
npm run build
npm run lint
npm run typecheck
npm run test:coverage
npm run test:policies
npm run test:package
```

The coverage command runs the complete suite and requires at least 80% lines and statements under `src/core`; Nix must be available. Category-specific test commands run without coverage instrumentation. The package smoke test creates a tarball, installs it into a temporary consumer, loads every export, starts and stops REST, executes the installed CLI, and loads all seven YAML pipelines.

## Conventions

- Follow the [GitFlow branch policy](./branching.md); routine PRs target `develop`.
- Use Conventional Commits for PR titles: `feat:`, `fix:`, `docs:`, `refactor:`, `perf:`, `test:`, `build:`, `ci:`, `chore:`, or `revert:`.
- Add or update behavioral tests for every bug fix.
- Do not claim a capability in public docs without an executable test or a clear experimental label.
- Never commit credentials, npm tokens, GitHub tokens, or private documentation.
