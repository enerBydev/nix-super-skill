import assert from "node:assert/strict";
import test from "node:test";
import { buildBackmergePrBody } from "./backmerge-pr-body.mjs";

test("builds a complete back-merge PR description without claiming unrun checks passed", () => {
  const body = buildBackmergePrBody("v0.2.2", "https://github.com/enerBydev/nix-super-skill/actions/runs/123");

  for (const heading of [
    "## Summary",
    "## Branch policy",
    "## Verification",
    "## Documentation and impact",
    "## GitFlow follow-up",
    "## Reviewer notes",
  ]) {
    assert.ok(body.includes(heading), `Missing section: ${heading}`);
  }
  assert.ok(body.includes("Base branch: `develop`"));
  assert.ok(body.includes("Source branch: `sync/main-to-develop-v0-2-2`"));
  assert.ok(body.includes("GitHub Release `v0.2.2`"));
  assert.ok(body.includes("actions/runs/123"));
  assert.ok(body.indexOf("[Sync Main to Develop run]") < body.indexOf("```text"));
  assert.ok(body.includes("required PR CI must pass before merge"));
  assert.ok(!body.includes("- [ ]"));
});

test("supports stable build metadata and omits an absent run URL", () => {
  const body = buildBackmergePrBody("v1.2.3+build.4");
  assert.ok(body.includes("sync/main-to-develop-v1-2-3+build-4"));
  assert.ok(body.includes("Release tag validated by the Sync Main to Develop workflow."));
});

for (const tag of ["", "0.2.2", "v0.2", "v0.2.2-rc.1", "v0.2.2; echo unsafe"]) {
  test(`rejects invalid release tag ${JSON.stringify(tag)}`, () => {
    assert.throws(() => buildBackmergePrBody(tag), /Invalid stable release tag/);
  });
}
