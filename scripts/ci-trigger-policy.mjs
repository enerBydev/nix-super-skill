const requiredPrEvents = ["opened", "synchronize", "reopened"];
const requiredPolicyJobs = ["conventional-commit", "branch-policy"];

export function validateCiTriggerWorkflows(ciWorkflow, prPolicyWorkflow) {
  const errors = [];
  const ciTypes = ciWorkflow.on?.pull_request?.types ?? [];
  const policyTypes = prPolicyWorkflow.on?.pull_request?.types ?? [];

  if (ciTypes.includes("edited")) errors.push("ci.yml must not run the full matrix on pull_request.edited");
  for (const event of requiredPrEvents) {
    if (!ciTypes.includes(event)) errors.push(`ci.yml is missing pull_request.${event}`);
    if (!policyTypes.includes(event)) errors.push(`pr-policy.yml is missing pull_request.${event}`);
  }
  if (!policyTypes.includes("edited")) errors.push("pr-policy.yml must validate pull_request.edited");

  for (const job of requiredPolicyJobs) {
    if (ciWorkflow.jobs?.[job]) errors.push(`ci.yml must move ${job} to pr-policy.yml`);
    if (!prPolicyWorkflow.jobs?.[job]) errors.push(`pr-policy.yml is missing ${job}`);
  }
  if (prPolicyWorkflow.jobs?.["conventional-commit"]?.name !== "Conventional Commit") {
    errors.push("Conventional Commit check name must remain stable");
  }
  if (prPolicyWorkflow.jobs?.["branch-policy"]?.name !== "Branch Policy") {
    errors.push("Branch Policy check name must remain stable");
  }

  const group = ciWorkflow.concurrency?.group ?? "";
  for (const expression of [
    "github.event_name",
    "github.event.pull_request.head.sha",
    "github.event.pull_request.head.ref",
    "github.sha",
    "github.ref_name",
  ]) {
    if (!group.includes(expression)) errors.push(`ci.yml concurrency group must include ${expression}`);
  }
  if (ciWorkflow.concurrency?.["cancel-in-progress"] !== true) {
    errors.push("ci.yml concurrency must cancel superseded runs");
  }

  return errors;
}
