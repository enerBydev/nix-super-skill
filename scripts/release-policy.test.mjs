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

function workflow({ condition = enabledCondition, run = evaluatorRun, includeDisabled = true, installRun = 'npm install --prefix "$RUNNER_TEMP/npm-cli" --global npm@11.21.3\n echo "$RUNNER_TEMP/npm-cli/bin" >> "$GITHUB_PATH"', npmVersionRun = 'test "$(npm --version)" = "11.21.3"', verifyRun = "for _ in $(seq 1 60); do sleep 15; done" } = {}) {
  const steps = [
    { name: "Evaluate npm publication intent", run },
    ...["Install npm CLI for Trusted Publishing", "Verify npm CLI for Trusted Publishing", "Publish to npm with provenance", "Verify expected npm version"]
      .map((name) => ({
        name,
        if: condition,
        run: name === "Install npm CLI for Trusted Publishing"
          ? installRun
          : name === "Verify npm CLI for Trusted Publishing"
            ? npmVersionRun
            : name === "Verify expected npm version" ? verifyRun : "npm publish",
      })),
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
  assert.equal(errors.length, 4);
});

test("rejects a missing case-sensitive evaluator", () => {
  const errors = validateReleaseWorkflow(workflow({ run: "echo enabled=true" }));
  assert.match(errors[0], /exact, case-sensitive/);
});

test("rejects a workflow without the disabled-publication notice", () => {
  const errors = validateReleaseWorkflow(workflow({ includeDisabled: false }));
  assert.match(errors[0], /disabled publication/);
});

test("rejects a privileged global npm CLI installation", () => {
  const errors = validateReleaseWorkflow(workflow({ installRun: "npm install -g npm@11.21.3" }));
  assert.match(errors[0], /RUNNER_TEMP/);
});

test("rejects a local npm CLI install whose bin directory is not on PATH", () => {
  const errors = validateReleaseWorkflow(workflow({
    installRun: 'npm install --prefix "$RUNNER_TEMP/npm-cli" npm@11.21.3\n echo "$RUNNER_TEMP/npm-cli/bin" >> "$GITHUB_PATH"',
  }));
  assert.match(errors[0], /install globally/);
});

test("rejects publishing without verifying the npm CLI version", () => {
  const errors = validateReleaseWorkflow(workflow({ npmVersionRun: "echo skipping" }));
  assert.match(errors[0], /compare the Trusted Publishing npm CLI version/);
});

test("rejects a mere textual mention of the npm CLI version", () => {
  const errors = validateReleaseWorkflow(workflow({ npmVersionRun: "echo npm --version 11.21.3" }));
  assert.match(errors[0], /compare the Trusted Publishing npm CLI version/);
});

test("rejects verification that runs after publication", () => {
  const release = workflow();
  const steps = release.jobs.publish.steps;
  const verification = steps.findIndex((step) => step.name === "Verify npm CLI for Trusted Publishing");
  const [moved] = steps.splice(verification, 1);
  steps.push(moved);
  const errors = validateReleaseWorkflow(release);
  assert.match(errors[0], /install, verify, and only then publish/);
});

test("rejects an npm readback window shorter than 15 minutes", () => {
  const errors = validateReleaseWorkflow(workflow({ verifyRun: "for _ in $(seq 1 12); do sleep 5; done" }));
  assert.match(errors[0], /15 minutes/);
});

test("accepts exactly one initial release heading", () => {
  assert.deepEqual(validateChangelog("## [0.1.0](compare)\n"), []);
});

test("rejects missing and duplicate initial release headings", () => {
  assert.equal(validateChangelog("## [Unreleased]\n").length, 1);
  assert.equal(validateChangelog("## [0.1.0]\n## [0.1.0] - 2026-12-01\n").length, 1);
});
