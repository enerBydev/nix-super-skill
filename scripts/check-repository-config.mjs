import { readdirSync, readFileSync } from "node:fs";
import YAML from "yaml";

const errors = [];
const dependabot = YAML.parse(readFileSync(".github/dependabot.yml", "utf8"));
for (const update of dependabot.updates ?? []) {
  if (update["target-branch"] !== "develop") {
    errors.push(`${update["package-ecosystem"]}: Dependabot version updates must target develop`);
  }
  for (const label of update.labels ?? []) {
    if (typeof label !== "string") errors.push(`${update["package-ecosystem"]}: label must be a string`);
  }
}

for (const file of readdirSync(".github/ISSUE_TEMPLATE").filter((name) => name.endsWith(".yml") && name !== "config.yml")) {
  const template = YAML.parse(readFileSync(`.github/ISSUE_TEMPLATE/${file}`, "utf8"));
  for (const label of template.labels ?? []) {
    if (typeof label !== "string") errors.push(`${file}: issue label must be a string`);
  }
}

for (const file of readdirSync(".github/workflows").filter((name) => name.endsWith(".yml"))) {
  const workflow = YAML.parse(readFileSync(`.github/workflows/${file}`, "utf8"));
  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    for (const [index, step] of (job.steps ?? []).entries()) {
      if (!step.uses) continue;
      const action = step.uses;
      if (!action.startsWith("./") && !/@[0-9a-f]{40}$/.test(action)) {
        errors.push(`${file}:${jobName}.steps[${index}] action is not pinned to a full SHA`);
      }
      if (action.startsWith("actions/checkout@") && step.with?.["persist-credentials"] !== (file === "sync-main-to-develop.yml")) {
        errors.push(`${file}:${jobName}.steps[${index}] has incorrect checkout credential persistence`);
      }
      if (action.startsWith("actions/setup-node@") && step.with?.["package-manager-cache"] !== false) {
        errors.push(`${file}:${jobName}.steps[${index}] must disable package-manager-cache`);
      }
    }
  }
}

const release = JSON.parse(readFileSync("release-please-config.json", "utf8"));
if (!release["pull-request-title-pattern"] || release["pull-request-title"]) {
  errors.push("Release Please must use pull-request-title-pattern");
}

const releaseWorkflow = YAML.parse(readFileSync(".github/workflows/release.yml", "utf8"));
for (const name of ["Install npm CLI for Trusted Publishing", "Publish to npm with provenance", "Verify expected npm version"]) {
  const step = releaseWorkflow.jobs.publish.steps.find((candidate) => candidate.name === name);
  const condition = step?.if ?? "";
  if (!condition.includes("inputs.verify_only != true") || !condition.includes("vars.NPM_PUBLISH_ENABLED == 'true'")) {
    errors.push(`${name} must require verify_only != true and NPM_PUBLISH_ENABLED == 'true'`);
  }
}
if (!releaseWorkflow.jobs.publish.steps.some((step) => step.name === "Confirm publication is disabled")) {
  errors.push("release.yml must report when NPM_PUBLISH_ENABLED disables publication");
}

const changelog = readFileSync("CHANGELOG.md", "utf8");
const initialReleaseHeadings = changelog.match(/^## \[0\.1\.0\].*$/gm) ?? [];
if (initialReleaseHeadings.length !== 1) {
  errors.push("CHANGELOG.md must contain exactly one 0.1.0 release heading");
}

if (errors.length > 0) {
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log("Repository automation configuration passed structural checks");
