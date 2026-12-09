export const MINING_JOB_NAME = "mine-sources";
export const MINING_GATE = "vars.MINING_ENABLED == 'true'";
export const MINING_SCRIPT = "scripts/run-scheduled-mining.mjs";
export const MINING_ARTIFACT_NAME = "mining-cache";
export const MINING_ARTIFACT_PATH = "${{ runner.temp }}/mining-cache";
export const MINING_ARTIFACT_RETENTION_DAYS = 2;
export const NIXPKGS_GATE = "vars.MINING_NIXPKGS_ENABLED == 'true'";
export const NIX_INSTALLER_ACTION = "DeterminateSystems/nix-installer-action";

const forbiddenPublicationCommands = ["npm publish", "gh release", "git push", "docker push"];
const pinnedUploadArtifact = /^actions\/upload-artifact@[0-9a-f]{40}$/;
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

  if (workflow.env?.ONNXRUNTIME_NODE_INSTALL !== "skip") {
    errors.push("scheduled-updaters.yml must skip optional ONNX Runtime CUDA downloads");
  }
  if (!isReadOnlyPermissions(workflow.permissions)) {
    errors.push("scheduled-updaters.yml must keep workflow permissions read-only");
  }
  return errors;
}
