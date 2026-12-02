import assert from "node:assert/strict";
import { test } from "node:test";
import { validateBranchPolicy } from "./check-branch-policy.mjs";

const allowed = [
  ["develop", "feature/gitflow-branch-policy"],
  ["develop", "fix/nix-timeout"],
  ["develop", "dependabot/npm_and_yarn/fastify-4.29.0"],
  ["develop", "sync/main-to-develop-v0-2-0"],
  ["release/0.2.0", "fix/release-candidate"],
  ["main", "release/0.2.0"],
  ["main", "hotfix/registry-auth"],
  ["main", "release-please--branches--main--components--nix-super-skill"],
  ["main", "dependabot/npm_and_yarn/fastify-4.29.0"],
  ["staging/0.2.0", "release/0.2.0"],
];

for (const [base, head] of allowed) {
  test(`allows ${head} -> ${base}`, () => {
    assert.deepEqual(validateBranchPolicy(base, head), []);
  });
}

const rejected = [
  ["main", "feature/direct-to-production"],
  ["main", "develop"],
  ["main", "release/next"],
  ["main", "staging/0.2.0"],
  ["develop", "main"],
  ["develop", "release/0.2.0"],
  ["develop", "random-branch"],
  ["release/0.2.0", "release/0.2.0"],
  ["staging/0.2.0", "release/0.2.1"],
  ["staging/0.2.0", "fix/direct-qa-change"],
];

for (const [base, head] of rejected) {
  test(`rejects ${head} -> ${base}`, () => {
    assert.notDeepEqual(validateBranchPolicy(base, head), []);
  });
}
