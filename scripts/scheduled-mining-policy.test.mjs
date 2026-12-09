import assert from "node:assert/strict";
import test from "node:test";
import { validateScheduledMiningWorkflow } from "./scheduled-mining-policy.mjs";

const sha = "a".repeat(40);

function validWorkflow() {
  return {
    permissions: { contents: "read" },
    env: { ONNXRUNTIME_NODE_INSTALL: "skip" },
    jobs: {
      "mine-sources": {
        if: "vars.MINING_ENABLED == 'true'",
        "timeout-minutes": 30,
        steps: [
          { uses: `actions/checkout@${sha}`, with: { "persist-credentials": false } },
          { uses: `actions/setup-node@${sha}`, with: { "package-manager-cache": false } },
          { run: "npm ci" },
          { run: "npm run build" },
          {
            run: "node scripts/run-scheduled-mining.mjs",
            env: {
              MINING_GITHUB_REPOSITORIES: "${{ vars.MINING_GITHUB_REPOSITORIES }}",
              MINING_GITHUB_TOKEN: "${{ secrets.MINING_GITHUB_TOKEN }}",
            },
          },
        ],
      },
    },
  };
}

test("accepts the bounded, gated, non-publishing mining job", () => {
  assert.deepEqual(validateScheduledMiningWorkflow(validWorkflow()), []);
});

test("requires the mining job to exist", () => {
  const workflow = validWorkflow();
  delete workflow.jobs["mine-sources"];
  assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes("missing")));
});

test("requires the exact repository-variable gate", () => {
  for (const value of [undefined, "vars.MINING_ENABLED != 'false'", "github.event_name == 'schedule'"]) {
    const workflow = validWorkflow();
    if (value === undefined) delete workflow.jobs["mine-sources"].if;
    else workflow.jobs["mine-sources"].if = value;
    assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes("gated exactly")));
  }
});

test("requires a bounded timeout and read-only permissions", () => {
  const workflow = validWorkflow();
  workflow.jobs["mine-sources"]["timeout-minutes"] = 500;
  workflow.jobs["mine-sources"].permissions = { contents: "write" };
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("bounded timeout")));
  assert.ok(errors.some((error) => error.includes("write permissions")));
});

test("rejects publication through artifacts or release commands", () => {
  const workflow = validWorkflow();
  workflow.jobs["mine-sources"].steps.push({ uses: `actions/upload-artifact@${sha}` });
  workflow.jobs["mine-sources"].steps.push({ run: "npm publish" });
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("publish artifacts")));
  assert.ok(errors.some((error) => error.includes("npm publish")));
});

test("rejects secrets interpolated into run scripts or action inputs", () => {
  const workflow = validWorkflow();
  workflow.jobs["mine-sources"].steps.push({ run: "echo ${{ secrets.MINING_GITHUB_TOKEN }}" });
  workflow.jobs["mine-sources"].steps.push({ uses: `actions/example@${sha}`, with: { token: "${{ secrets.MINING_GITHUB_TOKEN }}" } });
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("through env")));
  assert.ok(errors.some((error) => error.includes("with.token")));
});

test("requires the mining script and its repository-variable/secret inputs", () => {
  const workflow = validWorkflow();
  const step = workflow.jobs["mine-sources"].steps.find((candidate) => candidate.run?.includes("run-scheduled-mining"));
  step.run = "node other.mjs";
  delete step.env.MINING_GITHUB_REPOSITORIES;
  delete step.env.MINING_GITHUB_TOKEN;
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("must run scripts/run-scheduled-mining.mjs")));
  assert.ok(errors.some((error) => error.includes("MINING_GITHUB_REPOSITORIES")));
  assert.ok(errors.some((error) => error.includes("MINING_GITHUB_TOKEN")));
});

test("requires CUDA-free dependency installs and read-only workflow permissions", () => {
  const workflow = validWorkflow();
  delete workflow.env.ONNXRUNTIME_NODE_INSTALL;
  workflow.permissions = { contents: "write" };
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("CUDA")));
  assert.ok(errors.some((error) => error.includes("workflow permissions")));
});
