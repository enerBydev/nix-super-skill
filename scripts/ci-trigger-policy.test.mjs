import assert from "node:assert/strict";
import test from "node:test";
import { validateCiTriggerWorkflows } from "./ci-trigger-policy.mjs";

function validCi() {
  return {
    on: { pull_request: { types: ["opened", "synchronize", "reopened"] } },
    concurrency: {
      group: "ci-${{ github.event_name }}-${{ github.event.pull_request.head.sha || github.sha }}-${{ github.event.pull_request.head.ref || github.ref_name }}",
      "cancel-in-progress": true,
    },
    jobs: { "lint-and-typecheck": {} },
  };
}

function validPolicy() {
  return {
    on: { pull_request: { types: ["opened", "synchronize", "reopened", "edited"] } },
    jobs: {
      "conventional-commit": { name: "Conventional Commit" },
      "branch-policy": { name: "Branch Policy" },
    },
  };
}

test("accepts separated PR policy and deduplicated full CI triggers", () => {
  assert.deepEqual(validateCiTriggerWorkflows(validCi(), validPolicy()), []);
});

test("rejects full CI on edited and missing edited policy", () => {
  const ci = validCi();
  const policy = validPolicy();
  ci.on.pull_request.types.push("edited");
  policy.on.pull_request.types = ["opened"];
  const errors = validateCiTriggerWorkflows(ci, policy);
  assert.ok(errors.some((error) => error.includes("must not run the full matrix")));
  assert.ok(errors.some((error) => error.includes("must validate pull_request.edited")));
});

test("rejects duplicated or missing required policy jobs and renamed checks", () => {
  const ci = validCi();
  const policy = validPolicy();
  ci.jobs["branch-policy"] = {};
  delete policy.jobs["conventional-commit"];
  policy.jobs["branch-policy"].name = "Renamed Policy";
  const errors = validateCiTriggerWorkflows(ci, policy);
  assert.ok(errors.some((error) => error.includes("must move branch-policy")));
  assert.ok(errors.some((error) => error.includes("missing conventional-commit")));
  assert.ok(errors.some((error) => error.includes("Branch Policy check name must remain stable")));
});

test("rejects concurrency that can duplicate or cancel unrelated QA branches", () => {
  const ci = validCi();
  ci.concurrency = { group: "ci-${{ github.sha }}", "cancel-in-progress": false };
  const errors = validateCiTriggerWorkflows(ci, validPolicy());
  assert.ok(errors.some((error) => error.includes("event_name")));
  assert.ok(errors.some((error) => error.includes("head.ref")));
  assert.ok(errors.some((error) => error.includes("ref_name")));
  assert.ok(errors.some((error) => error.includes("cancel superseded runs")));
});

test("rejects cross-event concurrency that can cancel a required push run", () => {
  const ci = validCi();
  ci.concurrency = {
    group: "ci-${{ github.event.pull_request.head.sha || github.sha }}-${{ github.event.pull_request.head.ref || github.ref_name }}",
    "cancel-in-progress": true,
  };
  const errors = validateCiTriggerWorkflows(ci, validPolicy());
  assert.ok(errors.some((error) => error.includes("event_name")));
});
