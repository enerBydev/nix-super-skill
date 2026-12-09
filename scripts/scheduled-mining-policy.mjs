export const MINING_JOB_NAME = "mine-sources";
export const MINING_GATE = "vars.MINING_ENABLED == 'true'";
export const MINING_SCRIPT = "scripts/run-scheduled-mining.mjs";

const forbiddenPublicationCommands = ["npm publish", "gh release", "git push", "docker push"];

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
  if (!runText.includes(MINING_SCRIPT)) {
    errors.push(`${MINING_JOB_NAME} must run ${MINING_SCRIPT}`);
  }
  if (steps.some((step) => typeof step.uses === "string" && step.uses.startsWith("actions/upload-artifact@"))) {
    errors.push(`${MINING_JOB_NAME} must not publish artifacts`);
  }
  for (const command of forbiddenPublicationCommands) {
    if (runText.includes(command)) errors.push(`${MINING_JOB_NAME} must not run "${command}"`);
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

  const miningStep = steps.find((step) => (step.run ?? "").includes(MINING_SCRIPT));
  const env = miningStep?.env ?? {};
  if (!String(env.MINING_GITHUB_REPOSITORIES ?? "").includes("vars.MINING_GITHUB_REPOSITORIES")) {
    errors.push(`${MINING_JOB_NAME} must read MINING_GITHUB_REPOSITORIES from repository variables`);
  }
  if (!String(env.MINING_GITHUB_TOKEN ?? "").includes("secrets.MINING_GITHUB_TOKEN")) {
    errors.push(`${MINING_JOB_NAME} must read MINING_GITHUB_TOKEN from repository secrets`);
  }
  if (workflow.env?.ONNXRUNTIME_NODE_INSTALL !== "skip") {
    errors.push("scheduled-updaters.yml must skip optional ONNX Runtime CUDA downloads");
  }
  if (!isReadOnlyPermissions(workflow.permissions)) {
    errors.push("scheduled-updaters.yml must keep workflow permissions read-only");
  }
  return errors;
}
