import assert from "node:assert/strict";
import test from "node:test";
import {
  REBUILD_JOB_CONDITION,
  validateMiningArtifactConsumption,
  validateScheduledMiningWorkflow,
} from "./scheduled-mining-policy.mjs";

const sha = "a".repeat(40);

function validRebuildJob() {
  return {
    needs: ["update-docs", "update-wiki", "mine-sources"],
    if: REBUILD_JOB_CONDITION,
    permissions: { contents: "read", actions: "read" },
    steps: [
      {
        name: "Detect mining cache artifact",
        id: "mining-artifact",
        env: {
          GH_TOKEN: "${{ github.token }}",
          GH_REPO: "${{ github.repository }}",
          RUN_ID: "${{ github.run_id }}",
        },
        run: [
          'count="$(gh api "repos/${GH_REPO}/actions/runs/${RUN_ID}/artifacts?name=mining-cache" --jq \'.artifacts | length\')"',
          'if [ "$count" -eq 0 ]; then echo "present=false" >> "$GITHUB_OUTPUT"; fi',
        ].join("\n"),
      },
      {
        name: "Download mining cache",
        if: "steps.mining-artifact.outputs.present == 'true'",
        uses: `actions/download-artifact@${sha}`,
        with: { name: "mining-cache", path: "/tmp/mining-cache" },
      },
      {
        name: "Merge mining cache into knowledge cache",
        if: "steps.mining-artifact.outputs.present == 'true'",
        run: [
          'if [ "$documents" -eq 0 ]; then echo "::error::no documents"; exit 1; fi',
          "cp -a /tmp/mining-cache/. /tmp/knowledge-cache/",
        ].join("\n"),
      },
      {
        name: "Generate embeddings and persist index",
        env: { MINING_ARTIFACT_PRESENT: "${{ steps.mining-artifact.outputs.present }}" },
        run: [
          "node --input-type=module -e \"",
          "import { appendFile } from 'node:fs/promises';",
          "const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir: '/tmp/knowledge-cache', batchSize: 32 });",
          "if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);",
          "\"",
        ].join("\n"),
      },
    ],
  };
}

function validWorkflow() {
  return {
    permissions: { contents: "read" },
    env: { ONNXRUNTIME_NODE_INSTALL: "skip" },
    jobs: {
      "rebuild-embeddings": validRebuildJob(),
      "mine-sources": {
        if: "vars.MINING_ENABLED == 'true'",
        "timeout-minutes": 30,
        steps: [
          { uses: `actions/checkout@${sha}`, with: { "persist-credentials": false } },
          { uses: `actions/setup-node@${sha}`, with: { "package-manager-cache": false } },
          { run: "npm ci" },
          { run: "npm run build" },
          {
            name: "Install Nix",
            if: "vars.MINING_NIXPKGS_ENABLED == 'true'",
            uses: `DeterminateSystems/nix-installer-action@${sha}`,
            with: { determinate: false },
          },
          {
            run: "node scripts/run-scheduled-mining.mjs",
            env: {
              MINING_GITHUB_REPOSITORIES: "${{ vars.MINING_GITHUB_REPOSITORIES }}",
              MINING_GITHUB_TOKEN: "${{ secrets.MINING_GITHUB_TOKEN }}",
              MINING_NIXPKGS_ENABLED: "${{ vars.MINING_NIXPKGS_ENABLED }}",
              MINING_NIXPKGS_TIMEOUT_MS: "${{ vars.MINING_NIXPKGS_TIMEOUT_MS }}",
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

  const conditional = validWorkflow();
  artifactStep(conditional).if = "steps.github-mining.outcome == 'success'";
  assert.ok(validateScheduledMiningWorkflow(conditional).some((error) => error.includes("must not be conditional")));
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

function nixInstallStep(workflow) {
  return workflow.jobs["mine-sources"].steps.find(
    (step) => step.uses?.startsWith("DeterminateSystems/nix-installer-action@")
  );
}

test("does not require Nix when the nixpkgs gate is not wired", () => {
  const workflow = validWorkflow();
  workflow.jobs["mine-sources"].steps = workflow.jobs["mine-sources"].steps.filter((step) => step !== nixInstallStep(workflow));
  const mining = workflow.jobs["mine-sources"].steps.find((step) => step.run?.includes("run-scheduled-mining"));
  delete mining.env.MINING_NIXPKGS_ENABLED;
  delete mining.env.MINING_NIXPKGS_TIMEOUT_MS;
  assert.deepEqual(validateScheduledMiningWorkflow(workflow), []);
});

test("requires a pinned upstream Nix install when the nixpkgs gate is wired", () => {
  const missing = validWorkflow();
  const install = nixInstallStep(missing);
  missing.jobs["mine-sources"].steps = missing.jobs["mine-sources"].steps.filter((step) => step !== install);
  assert.ok(validateScheduledMiningWorkflow(missing).some((error) => error.includes("install Nix exactly once")));

  const unpinned = validWorkflow();
  nixInstallStep(unpinned).uses = "DeterminateSystems/nix-installer-action@main";
  assert.ok(validateScheduledMiningWorkflow(unpinned).some((error) => error.includes("pinned to a full commit SHA")));

  const determinate = validWorkflow();
  nixInstallStep(determinate).with.determinate = true;
  assert.ok(validateScheduledMiningWorkflow(determinate).some((error) => error.includes("determinate: false")));

  const ungated = validWorkflow();
  delete nixInstallStep(ungated).if;
  assert.ok(validateScheduledMiningWorkflow(ungated).some((error) => error.includes("gated exactly")));

  const late = validWorkflow();
  const job = late.jobs["mine-sources"];
  const lateInstall = nixInstallStep(late);
  job.steps = [...job.steps.filter((step) => step !== lateInstall), lateInstall];
  assert.ok(validateScheduledMiningWorkflow(late).some((error) => error.includes("install Nix before mining")));
});

function rebuildStep(workflow, name) {
  return workflow.jobs["rebuild-embeddings"].steps.find((step) => step.name === name);
}

test("requires the rebuild job to consume the mining artifact after mining", () => {
  const missing = validWorkflow();
  delete missing.jobs["rebuild-embeddings"];
  assert.ok(validateScheduledMiningWorkflow(missing).some((error) => error.includes("missing the rebuild-embeddings")));

  const independent = validWorkflow();
  independent.jobs["rebuild-embeddings"].needs = ["update-docs", "update-wiki"];
  assert.ok(validateScheduledMiningWorkflow(independent).some((error) => error.includes("depend on mine-sources")));

  const gated = validWorkflow();
  delete gated.jobs["rebuild-embeddings"].if;
  const gatedErrors = validateScheduledMiningWorkflow(gated);
  assert.ok(gatedErrors.some((error) => error.includes("require update-docs success")));
  assert.ok(gatedErrors.some((error) => error.includes("require update-wiki success")));

  const permissions = validWorkflow();
  permissions.jobs["rebuild-embeddings"].permissions = { contents: "read", actions: "write" };
  assert.ok(validateScheduledMiningWorkflow(permissions).some((error) => error.includes("actions: read")));

  const secret = validWorkflow();
  secret.jobs["rebuild-embeddings"].steps.push({ run: "echo ${{ secrets.MINING_GITHUB_TOKEN }}" });
  assert.ok(validateScheduledMiningWorkflow(secret).some((error) => error.includes("never read repository secrets")));
});

test("requires deterministic artifact detection before any download", () => {
  const missing = validWorkflow();
  const detect = rebuildStep(missing, "Detect mining cache artifact");
  missing.jobs["rebuild-embeddings"].steps = missing.jobs["rebuild-embeddings"].steps.filter((step) => step !== detect);
  assert.ok(validateScheduledMiningWorkflow(missing).some((error) => error.includes("must detect the mining-cache")));

  for (const [mutate, expected] of [
    [(step) => { step.run = "echo present=true >> \"$GITHUB_OUTPUT\""; }, "through gh api"],
    [(step) => { step.run = "gh api repos/x/y/actions/artifacts"; }, "by name"],
    [(step) => { step.run = "gh api repos/x/y/actions/artifacts?name=mining-cache"; }, "this workflow run"],
    [(step) => { step.env.GH_TOKEN = "${{ secrets.MINING_GITHUB_TOKEN }}"; }, "github.token"],
    [(step) => { delete step.id; }, "step id"],
  ]) {
    const workflow = validWorkflow();
    mutate(rebuildStep(workflow, "Detect mining cache artifact"));
    assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes(expected)), expected);
  }
});

test("requires a pinned, conditional mining download", () => {
  const download = (workflow) => rebuildStep(workflow, "Download mining cache");

  const unpinned = validWorkflow();
  download(unpinned).uses = "actions/download-artifact@v8";
  assert.ok(validateScheduledMiningWorkflow(unpinned).some((error) => error.includes("pinned to a full commit SHA")));

  const unconditional = validWorkflow();
  delete download(unconditional).if;
  assert.ok(validateScheduledMiningWorkflow(unconditional).some((error) => error.includes("only when the detection step reports it present")));

  const wrongPath = validWorkflow();
  download(wrongPath).with.path = "/tmp/elsewhere";
  assert.ok(validateScheduledMiningWorkflow(wrongPath).some((error) => error.includes("/tmp/mining-cache")));

  const duplicate = validWorkflow();
  duplicate.jobs["rebuild-embeddings"].steps.push({ ...download(duplicate) });
  assert.ok(validateScheduledMiningWorkflow(duplicate).some((error) => error.includes("exactly once")));

  const early = validWorkflow();
  const job = early.jobs["rebuild-embeddings"];
  const detect = rebuildStep(early, "Detect mining cache artifact");
  const miningDownload = download(early);
  const rest = job.steps.filter((step) => step !== detect && step !== miningDownload);
  job.steps = [miningDownload, detect, ...rest];
  assert.ok(validateScheduledMiningWorkflow(early).some((error) => error.includes("before downloading")));
});

test("requires the mining cache to be merged where embeddings are read", () => {
  const missing = validWorkflow();
  const merge = rebuildStep(missing, "Merge mining cache into knowledge cache");
  missing.jobs["rebuild-embeddings"].steps = missing.jobs["rebuild-embeddings"].steps.filter((step) => step !== merge);
  assert.ok(validateScheduledMiningWorkflow(missing).some((error) => error.includes("must merge the mining cache")));

  const unconditional = validWorkflow();
  delete rebuildStep(unconditional, "Merge mining cache into knowledge cache").if;
  assert.ok(validateScheduledMiningWorkflow(unconditional).some((error) => error.includes("only when the detection step reports the artifact present")));

  const wrongTarget = validWorkflow();
  rebuildStep(wrongTarget, "Merge mining cache into knowledge cache").run = "cp -a /tmp/mining-cache/. /tmp/other/";
  assert.ok(validateScheduledMiningWorkflow(wrongTarget).some((error) => error.includes("must copy /tmp/mining-cache into /tmp/knowledge-cache")));

  const silent = validWorkflow();
  rebuildStep(silent, "Merge mining cache into knowledge cache").run = "cp -a /tmp/mining-cache/. /tmp/knowledge-cache/";
  assert.ok(validateScheduledMiningWorkflow(silent).some((error) => error.includes("fail loudly")));

  const wrongCacheDir = validWorkflow();
  rebuildStep(wrongCacheDir, "Generate embeddings and persist index").run =
    "const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir: '/tmp/docs-only', batchSize: 32 });\nif (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);";
  assert.ok(validateScheduledMiningWorkflow(wrongCacheDir).some((error) => error.includes("/tmp/knowledge-cache")));

  const noSummary = validWorkflow();
  rebuildStep(noSummary, "Generate embeddings and persist index").run =
    "const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir: '/tmp/knowledge-cache', batchSize: 32 });";
  assert.ok(validateScheduledMiningWorkflow(noSummary).some((error) => error.includes("job summary")));
});

test("requires docs/wiki success and treats mining as optional in the rebuild condition", () => {
  // The canonical condition, plus an equivalent expression with double quotes.
  for (const value of [
    REBUILD_JOB_CONDITION,
    "!cancelled() && needs.update-docs.result == 'success' && needs.update-wiki.result == 'success'",
    '!cancelled() && needs.update-docs.result == "success" && needs.update-wiki.result == "success"',
  ]) {
    const workflow = validWorkflow();
    workflow.jobs["rebuild-embeddings"].if = value;
    assert.deepEqual(validateScheduledMiningWorkflow(workflow), [], value);
  }

  // `always()` would run after a failed docs/wiki fetch and obscure it.
  const always = validWorkflow();
  always.jobs["rebuild-embeddings"].if = "always() && !cancelled()";
  const alwaysErrors = validateScheduledMiningWorkflow(always);
  assert.ok(alwaysErrors.some((error) => error.includes("must not use always()")));
  assert.ok(alwaysErrors.some((error) => error.includes("require update-docs success")));
  assert.ok(alwaysErrors.some((error) => error.includes("require update-wiki success")));

  // A bare dependency, failure(), or an explicit docs/wiki failure condition is rejected.
  for (const [value, expected] of [
    ["!cancelled() && needs.update-docs.result == 'success'", "update-wiki"],
    ["!cancelled() && needs.update-wiki.result == 'success'", "update-docs"],
    ["!cancelled() && failure()", "update-docs"],
    ["!cancelled() && needs.update-docs.result == 'failure' && needs.update-wiki.result == 'success'", "update-docs"],
    ["!cancelled() && needs.update-docs.result != 'failure' && needs.update-wiki.result == 'success'", "update-docs"],
  ]) {
    const workflow = validWorkflow();
    workflow.jobs["rebuild-embeddings"].if = value;
    assert.ok(validateScheduledMiningWorkflow(workflow).some((error) => error.includes(`require ${expected} success`)), value);
  }

  // Mining stays optional: no failure() or mine-sources result condition.
  for (const value of [
    "!cancelled() && needs.update-docs.result == 'success' && needs.update-wiki.result == 'success' && failure()",
    "!cancelled() && needs.update-docs.result == 'success' && needs.update-wiki.result == 'success' && needs.mine-sources.result == 'success'",
  ]) {
    const workflow = validWorkflow();
    workflow.jobs["rebuild-embeddings"].if = value;
    const errors = validateScheduledMiningWorkflow(workflow);
    assert.ok(errors.some((error) => error.includes("treat mine-sources as optional")), value);
  }

  // Evaluating results requires the dependencies to be declared.
  const missingNeeds = validWorkflow();
  missingNeeds.jobs["rebuild-embeddings"].needs = ["update-docs", "mine-sources"];
  const needsErrors = validateScheduledMiningWorkflow(missingNeeds);
  assert.ok(needsErrors.some((error) => error.includes("depend on update-wiki")));
});

test("accepts the rebuild job without any mining artifact as a docs/wiki-only run", () => {
  // Detection returning present=false is a workflow expression, not a policy
  // error: the download and merge steps are skipped and the index still builds.
  assert.deepEqual(validateMiningArtifactConsumption(validWorkflow()), []);
});

test("requires the nixpkgs gate and its timeout to come from repository variables", () => {
  const wrongGate = validWorkflow();
  const mining = wrongGate.jobs["mine-sources"].steps.find((step) => step.run?.includes("run-scheduled-mining"));
  mining.env.MINING_NIXPKGS_ENABLED = "true";
  assert.ok(validateScheduledMiningWorkflow(wrongGate).some((error) => error.includes("MINING_NIXPKGS_ENABLED")));

  const missingTimeout = validWorkflow();
  const step = missingTimeout.jobs["mine-sources"].steps.find((candidate) => candidate.run?.includes("run-scheduled-mining"));
  delete step.env.MINING_NIXPKGS_TIMEOUT_MS;
  assert.ok(validateScheduledMiningWorkflow(missingTimeout).some((error) => error.includes("MINING_NIXPKGS_TIMEOUT_MS")));
});
