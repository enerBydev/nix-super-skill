import assert from "node:assert/strict";
import { test } from "node:test";
import { validateChangelog, validateReleaseWorkflow } from "./release-policy.mjs";

const enabledCondition = "steps.publication.outputs.enabled == 'true'";
const evaluatorRun = `
if [ "$NPM_PUBLISH_ENABLED" = "true" ] && [ "$VERIFY_ONLY" != "true" ]; then
  echo "enabled=true" >> "$GITHUB_OUTPUT"
else
  echo "enabled=false" >> "$GITHUB_OUTPUT"
fi
`;

function workflow({ condition = enabledCondition, run = evaluatorRun, includeDisabled = true } = {}) {
  const steps = [
    { name: "Evaluate npm publication intent", run },
    ...["Install npm CLI for Trusted Publishing", "Publish to npm with provenance", "Verify expected npm version"]
      .map((name) => ({ name, if: condition })),
  ];
  if (includeDisabled) {
    steps.push({
      name: "Confirm publication is disabled",
      if: "steps.publication.outputs.enabled == 'false' && inputs.verify_only != true",
    });
  }
  return { jobs: { publish: { steps } } };
}

test("accepts a guarded release workflow", () => {
  assert.deepEqual(validateReleaseWorkflow(workflow()), []);
});

test("rejects a publication condition using OR instead of AND", () => {
  const errors = validateReleaseWorkflow(workflow({ condition: "steps.publication.outputs.enabled == 'true' || inputs.verify_only != true" }));
  assert.equal(errors.length, 3);
});

test("rejects a missing case-sensitive evaluator", () => {
  const errors = validateReleaseWorkflow(workflow({ run: "echo enabled=true" }));
  assert.match(errors[0], /exact, case-sensitive/);
});

test("rejects a workflow without the disabled-publication notice", () => {
  const errors = validateReleaseWorkflow(workflow({ includeDisabled: false }));
  assert.match(errors[0], /disabled publication/);
});

test("accepts exactly one initial release heading", () => {
  assert.deepEqual(validateChangelog("## [0.1.0](compare)\n"), []);
});

test("rejects missing and duplicate initial release headings", () => {
  assert.equal(validateChangelog("## [Unreleased]\n").length, 1);
  assert.equal(validateChangelog("## [0.1.0]\n## [0.1.0] - 2026-12-01\n").length, 1);
});
