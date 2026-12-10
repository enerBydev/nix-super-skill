export const MINING_JOB_NAME = "mine-sources";
export const MINING_GATE = "vars.MINING_ENABLED == 'true'";
export const MINING_SCRIPT = "scripts/run-scheduled-mining.mjs";
export const MINING_ARTIFACT_NAME = "mining-cache";
export const MINING_ARTIFACT_PATH = "${{ runner.temp }}/mining-cache";
export const MINING_ARTIFACT_RETENTION_DAYS = 2;
export const NIXPKGS_GATE = "vars.MINING_NIXPKGS_ENABLED == 'true'";
export const NIX_INSTALLER_ACTION = "DeterminateSystems/nix-installer-action";
export const REBUILD_JOB_NAME = "rebuild-embeddings";
export const MINING_ARTIFACT_DETECT_STEP = "Detect mining cache artifact";
export const MINING_ARTIFACT_DOWNLOAD_STEP = "Download mining cache";
export const MINING_ARTIFACT_MERGE_STEP = "Merge mining cache into knowledge cache";
export const KNOWLEDGE_CACHE_DIR = "/tmp/knowledge-cache";
export const MINING_DOWNLOAD_DIR = "/tmp/mining-cache";

const forbiddenPublicationCommands = ["npm publish", "gh release", "git push", "docker push"];
const pinnedUploadArtifact = /^actions\/upload-artifact@[0-9a-f]{40}$/;
const pinnedDownloadArtifact = /^actions\/download-artifact@[0-9a-f]{40}$/;
const pinnedNixInstaller = /^DeterminateSystems\/nix-installer-action@[0-9a-f]{40}$/;

function isReadOnlyPermissions(permissions) {
  return Object.values(permissions ?? {}).every((value) => value === "read" || value === "none");
}

export function validateScheduledMiningWorkflow(workflow) {
  const errors = [];
  const job = workflow.jobs?.[MINING_JOB_NAME];
  if (!job) {
    errors.push(`scheduled-updaters.yml is missing the ${MINING_JOB_NAME} job`);
    return errors;
  }

  if (String(job.if ?? "").trim() !== MINING_GATE) {
    errors.push(`${MINING_JOB_NAME} must be gated exactly by ${MINING_GATE}`);
  }
  const timeout = job["timeout-minutes"];
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 60) {
    errors.push(`${MINING_JOB_NAME} must set a bounded timeout-minutes between 1 and 60`);
  }
  if (!isReadOnlyPermissions(job.permissions)) {
    errors.push(`${MINING_JOB_NAME} must not request write permissions`);
  }

  const steps = job.steps ?? [];
  const runText = steps.map((step) => step.run ?? "").join("\n");
  const miningIndex = steps.findIndex((step) => (step.run ?? "").includes(MINING_SCRIPT));
  if (miningIndex < 0) {
    errors.push(`${MINING_JOB_NAME} must run ${MINING_SCRIPT}`);
  }
  for (const command of forbiddenPublicationCommands) {
    if (runText.includes(command)) errors.push(`${MINING_JOB_NAME} must not run "${command}"`);
  }

  const artifactSteps = steps.filter(
    (step) => typeof step.uses === "string" && step.uses.startsWith("actions/upload-artifact@")
  );
  if (artifactSteps.length !== 1) {
    errors.push(`${MINING_JOB_NAME} must upload exactly one ${MINING_ARTIFACT_NAME} artifact`);
  }
  const artifact = artifactSteps[0];
  if (artifact) {
    if (!pinnedUploadArtifact.test(artifact.uses)) {
      errors.push(`${MINING_JOB_NAME} upload-artifact must be pinned to a full commit SHA`);
    }
    if (artifact.with?.name !== MINING_ARTIFACT_NAME) {
      errors.push(`${MINING_JOB_NAME} artifact must be named ${MINING_ARTIFACT_NAME}`);
    }
    if (artifact.with?.path !== MINING_ARTIFACT_PATH) {
      errors.push(`${MINING_JOB_NAME} artifact must upload ${MINING_ARTIFACT_PATH}`);
    }
    if (artifact.with?.["if-no-files-found"] !== "error") {
      errors.push(`${MINING_JOB_NAME} artifact must set if-no-files-found: error`);
    }
    if (artifact.with?.["retention-days"] !== MINING_ARTIFACT_RETENTION_DAYS) {
      errors.push(`${MINING_JOB_NAME} artifact must retain for ${MINING_ARTIFACT_RETENTION_DAYS} days`);
    }
    if (steps.indexOf(artifact) < miningIndex) {
      errors.push(`${MINING_JOB_NAME} artifact must be uploaded after mining`);
    }
    if (artifact.if !== undefined) {
      errors.push(`${MINING_JOB_NAME} artifact upload must not be conditional so nixpkgs-only runs are retained`);
    }
  }

  for (const [index, step] of steps.entries()) {
    if (typeof step.run === "string" && step.run.includes("secrets.")) {
      errors.push(`${MINING_JOB_NAME}.steps[${index}] must pass secrets through env, never into a run script`);
    }
    for (const [key, value] of Object.entries(step.with ?? {})) {
      if (typeof value === "string" && value.includes("secrets.")) {
        errors.push(`${MINING_JOB_NAME}.steps[${index}].with.${key} must not receive secrets`);
      }
    }
  }

  const miningStep = steps[miningIndex];
  const env = miningStep?.env ?? {};
  if (!String(env.MINING_GITHUB_REPOSITORIES ?? "").includes("vars.MINING_GITHUB_REPOSITORIES")) {
    errors.push(`${MINING_JOB_NAME} must read MINING_GITHUB_REPOSITORIES from repository variables`);
  }
  if (!String(env.MINING_GITHUB_TOKEN ?? "").includes("secrets.MINING_GITHUB_TOKEN")) {
    errors.push(`${MINING_JOB_NAME} must read MINING_GITHUB_TOKEN from repository secrets`);
  }
  if (env.NIX_SUPER_SKILL_DATA_DIR !== MINING_ARTIFACT_PATH) {
    errors.push(`${MINING_JOB_NAME} must write the mining cache to ${MINING_ARTIFACT_PATH}`);
  }

  // Nix is only required when the nixpkgs mining gate is wired into the job.
  if (String(env.MINING_NIXPKGS_ENABLED ?? "").trim() !== "") {
    if (String(env.MINING_NIXPKGS_ENABLED).trim() !== "${{ vars.MINING_NIXPKGS_ENABLED }}") {
      errors.push(`${MINING_JOB_NAME} must read MINING_NIXPKGS_ENABLED from repository variables`);
    }
    if (!String(env.MINING_NIXPKGS_TIMEOUT_MS ?? "").includes("vars.MINING_NIXPKGS_TIMEOUT_MS")) {
      errors.push(`${MINING_JOB_NAME} must read MINING_NIXPKGS_TIMEOUT_MS from repository variables`);
    }

    const nixInstalls = steps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => typeof step.uses === "string" && step.uses.startsWith(`${NIX_INSTALLER_ACTION}@`));
    if (nixInstalls.length !== 1) {
      errors.push(`${MINING_JOB_NAME} must install Nix exactly once when nixpkgs mining is gated`);
    }
    const nixInstall = nixInstalls[0];
    if (nixInstall) {
      if (!pinnedNixInstaller.test(nixInstall.step.uses)) {
        errors.push(`${MINING_JOB_NAME} nix-installer-action must be pinned to a full commit SHA`);
      }
      if (nixInstall.step.with?.determinate !== false) {
        errors.push(`${MINING_JOB_NAME} must install upstream Nix with determinate: false`);
      }
      if (String(nixInstall.step.if ?? "").trim() !== NIXPKGS_GATE) {
        errors.push(`${MINING_JOB_NAME} Nix install must be gated exactly by ${NIXPKGS_GATE}`);
      }
      if (nixInstall.index > miningIndex) {
        errors.push(`${MINING_JOB_NAME} must install Nix before mining`);
      }
    }
  }

  errors.push(...validateMiningArtifactConsumption(workflow));

  if (workflow.env?.ONNXRUNTIME_NODE_INSTALL !== "skip") {
    errors.push("scheduled-updaters.yml must skip optional ONNX Runtime CUDA downloads");
  }
  if (!isReadOnlyPermissions(workflow.permissions)) {
    errors.push("scheduled-updaters.yml must keep workflow permissions read-only");
  }
  return errors;
}

function stepByName(steps, name) {
  return steps.find((step) => step.name === name);
}

export const REBUILD_JOB_CONDITION =
  "!cancelled() && needs.update-docs.result == 'success' && needs.update-wiki.result == 'success'";
export const REQUIRED_REBUILD_NEEDS = ["update-docs", "update-wiki"];

/** GitHub expressions normalize single quotes and whitespace; compare compactly. */
function compactExpression(value) {
  return String(value ?? "").replace(/\s+/g, "").replace(/"/g, "'");
}

/**
 * The rebuild job must consume the mining artifact deterministically: detect it
 * for this run, download it only when present with a pinned action, merge it
 * where EmbeddingRebuild reads documents, and never fail the docs/wiki index
 * just because mining was skipped. Docs/wiki remain required: a failed fetch
 * must stay the visible failure instead of a downstream artifact error.
 */
export function validateMiningArtifactConsumption(workflow) {
  const errors = [];
  const job = workflow.jobs?.[REBUILD_JOB_NAME];
  if (!job) {
    errors.push(`scheduled-updaters.yml is missing the ${REBUILD_JOB_NAME} job`);
    return errors;
  }

  const needs = Array.isArray(job.needs) ? job.needs : [job.needs];
  if (!needs.includes(MINING_JOB_NAME)) {
    errors.push(`${REBUILD_JOB_NAME} must depend on ${MINING_JOB_NAME} so artifact detection sees its result`);
  }

  const condition = compactExpression(job.if);
  if (condition.includes("always()")) {
    errors.push(`${REBUILD_JOB_NAME} must not use always(): it would run when docs/wiki failed and obscure that failure`);
  }
  for (const source of REQUIRED_REBUILD_NEEDS) {
    if (!needs.includes(source)) {
      errors.push(`${REBUILD_JOB_NAME} must depend on ${source} to evaluate its result`);
    }
    // Any condition that does not require this source's success (including a
    // bare runs-after dependency or failure()/cancelled() variants) is rejected.
    const required = new RegExp(`needs\\.${source}\\.result=='success'`);
    const negated = new RegExp(`needs\\.${source}\\.result!='success'`);
    if (!required.test(condition) || negated.test(condition)) {
      errors.push(`${REBUILD_JOB_NAME} must require ${source} success in its condition so docs/wiki failures stay visible`);
    }
  }
  if (!condition.includes("!cancelled()")) {
    errors.push(`${REBUILD_JOB_NAME} condition must include !cancelled()`);
  }
  if (condition.includes("failure()") || condition.includes("needs.mine-sources.result")) {
    errors.push(`${REBUILD_JOB_NAME} must treat ${MINING_JOB_NAME} as optional: no failure() or mine-sources result condition`);
  }
  if (job.permissions?.actions !== "read") {
    errors.push(`${REBUILD_JOB_NAME} must request actions: read to query this run's artifacts`);
  }
  if (job.permissions?.contents !== "read") {
    errors.push(`${REBUILD_JOB_NAME} must keep contents: read`);
  }
  for (const step of job.steps ?? []) {
    if (typeof step.run === "string" && step.run.includes("secrets.")) {
      errors.push(`${REBUILD_JOB_NAME} must never read repository secrets`);
    }
  }

  const steps = job.steps ?? [];
  const detectIndex = steps.findIndex((step) => step.name === MINING_ARTIFACT_DETECT_STEP);
  const detect = steps[detectIndex];
  if (!detect) {
    errors.push(`${REBUILD_JOB_NAME} must detect the ${MINING_ARTIFACT_NAME} artifact before downloading it`);
  } else {
    if (typeof detect.id !== "string" || detect.id.trim() === "") {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must set a step id so later steps can read its result`);
    }
    if (!String(detect.run ?? "").includes("gh api")) {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must query the artifact through gh api`);
    }
    if (!String(detect.run ?? "").includes(MINING_ARTIFACT_NAME)) {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must query the ${MINING_ARTIFACT_NAME} artifact by name`);
    }
    if (!String(detect.run ?? "").includes("actions/runs/")) {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must scope the lookup to this workflow run`);
    }
    if (!String(detect.env?.GH_TOKEN ?? "").includes("github.token")) {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must authenticate with github.token, not a repository secret`);
    }
    if (!String(detect.run ?? "").includes("GITHUB_OUTPUT")) {
      errors.push(`${MINING_ARTIFACT_DETECT_STEP} must publish its result through GITHUB_OUTPUT`);
    }
  }
  const detectOutput = detect?.id ? `steps.${detect.id}.outputs.present` : undefined;

  const downloads = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => typeof step.uses === "string" && step.uses.startsWith("actions/download-artifact@"));
  const miningDownloads = downloads.filter(({ step }) => step.with?.name === MINING_ARTIFACT_NAME);
  if (miningDownloads.length !== 1) {
    errors.push(`${REBUILD_JOB_NAME} must download the ${MINING_ARTIFACT_NAME} artifact exactly once`);
  }
  const download = miningDownloads[0];
  if (download) {
    if (!pinnedDownloadArtifact.test(download.step.uses)) {
      errors.push(`${REBUILD_JOB_NAME} download-artifact must be pinned to a full commit SHA`);
    }
    if (download.step.with?.path !== MINING_DOWNLOAD_DIR) {
      errors.push(`${REBUILD_JOB_NAME} must download the mining cache into ${MINING_DOWNLOAD_DIR}`);
    }
    if (!detectOutput || String(download.step.if ?? "").trim() !== `${detectOutput} == 'true'`) {
      errors.push(`${REBUILD_JOB_NAME} must download the mining cache only when the detection step reports it present`);
    }
    if (detectIndex >= 0 && download.index < detectIndex) {
      errors.push(`${REBUILD_JOB_NAME} must detect the mining artifact before downloading it`);
    }
  }

  const merge = stepByName(steps, MINING_ARTIFACT_MERGE_STEP);
  if (!merge) {
    errors.push(`${REBUILD_JOB_NAME} must merge the mining cache into ${KNOWLEDGE_CACHE_DIR}`);
  } else {
    if (!detectOutput || String(merge.if ?? "").trim() !== `${detectOutput} == 'true'`) {
      errors.push(`${MINING_ARTIFACT_MERGE_STEP} must run only when the detection step reports the artifact present`);
    }
    if (!String(merge.run ?? "").includes(`${MINING_DOWNLOAD_DIR}/. ${KNOWLEDGE_CACHE_DIR}/`)) {
      errors.push(`${MINING_ARTIFACT_MERGE_STEP} must copy ${MINING_DOWNLOAD_DIR} into ${KNOWLEDGE_CACHE_DIR}`);
    }
    if (!String(merge.run ?? "").includes("exit 1")) {
      errors.push(`${MINING_ARTIFACT_MERGE_STEP} must fail loudly on an empty or document-less artifact`);
    }
  }

  const rebuild = steps.find((step) => typeof step.run === "string" && step.run.includes("EmbeddingRebuild"));
  if (!rebuild) {
    errors.push(`${REBUILD_JOB_NAME} must run EmbeddingRebuild`);
  } else if (!String(rebuild.run ?? "").includes(`cacheDir: '${KNOWLEDGE_CACHE_DIR}'`)) {
    errors.push(`${REBUILD_JOB_NAME} must read embeddings from ${KNOWLEDGE_CACHE_DIR}`);
  }
  const summary = steps.find((step) => typeof step.run === "string" && step.run.includes("GITHUB_STEP_SUMMARY"));
  if (!summary) {
    errors.push(`${REBUILD_JOB_NAME} must record index counts in the job summary`);
  }

  return errors;
}
