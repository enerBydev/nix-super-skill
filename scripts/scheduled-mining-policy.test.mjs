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
              NIX_SUPER_SKILL_DATA_DIR: "${{ runner.temp }}/mining-cache",
            },
          },
          {
            uses: `actions/upload-artifact@${sha}`,
            with: {
              name: "mining-cache",
              path: "${{ runner.temp }}/mining-cache",
              "if-no-files-found": "error",
              "retention-days": 2,
            },
          },
        ],
      },
    },
  };
}

function artifactStep(workflow) {
  return workflow.jobs["mine-sources"].steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
}

test("accepts the bounded, gated mining job with a retained cache artifact", () => {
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

test("requires exactly one pinned mining-cache artifact", () => {
  const missing = validWorkflow();
  missing.jobs["mine-sources"].steps = missing.jobs["mine-sources"].steps.filter(
    (step) => !step.uses?.startsWith("actions/upload-artifact@")
  );
  assert.ok(validateScheduledMiningWorkflow(missing).some((error) => error.includes("exactly one mining-cache")));

  const duplicate = validWorkflow();
  duplicate.jobs["mine-sources"].steps.push({ uses: `actions/upload-artifact@${sha}`, with: { name: "other" } });
  assert.ok(validateScheduledMiningWorkflow(duplicate).some((error) => error.includes("exactly one mining-cache")));

  const unpinned = validWorkflow();
  artifactStep(unpinned).uses = "actions/upload-artifact@v7";
  assert.ok(validateScheduledMiningWorkflow(unpinned).some((error) => error.includes("pinned to a full commit SHA")));
});

test("requires the cache name, path, error-on-empty, and short retention", () => {
  for (const [key, value, expected] of [
    ["name", "other-cache", "named mining-cache"],
    ["path", "${{ runner.temp }}/other", "upload ${{ runner.temp }}/mining-cache"],
    ["if-no-files-found", "warn", "if-no-files-found: error"],
    ["retention-days", 30, "retain for 2 days"],
  ]) {
    const workflow = validWorkflow();
    artifactStep(workflow).with[key] = value;
    assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes(expected)), key);
  }
});

test("requires the artifact to be uploaded after mining from the configured data directory", () => {
  const workflow = validWorkflow();
  const job = workflow.jobs["mine-sources"];
  const artifact = artifactStep(workflow);
  job.steps = [artifact, ...job.steps.filter((step) => step !== artifact)];
  const mining = job.steps.find((step) => step.run?.includes("run-scheduled-mining"));
  mining.env.NIX_SUPER_SKILL_DATA_DIR = "/tmp/elsewhere";
  const errors = validateScheduledMiningWorkflow(workflow);
  assert.ok(errors.some((error) => error.includes("uploaded after mining")));
  assert.ok(errors.some((error) => error.includes("write the mining cache")));
});

test("rejects release commands", () => {
  const workflow = validWorkflow();
  workflow.jobs["mine-sources"].steps.push({ run: "npm publish" });
  assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes("npm publish")));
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
