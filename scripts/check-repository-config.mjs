import { existsSync, readdirSync, readFileSync } from "node:fs";
import YAML from "yaml";
import { validateCiTriggerWorkflows } from "./ci-trigger-policy.mjs";
import { validateInstallScriptPolicy } from "./install-script-policy.mjs";
import { validateChangelog, validateReleaseWorkflow } from "./release-policy.mjs";
import { validateScheduledMiningWorkflow } from "./scheduled-mining-policy.mjs";
import { skillMarkdownPath, validateSkillManifest } from "./skill-manifest-policy.mjs";
import { evaluateTypeScript7Readiness } from "./typescript-toolchain-policy.mjs";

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
  const usesNpmCi = Object.values(workflow.jobs ?? {}).some((job) =>
    (job.steps ?? []).some((step) => typeof step.run === "string" && /\bnpm ci\b/.test(step.run))
  );
  if (usesNpmCi && workflow.env?.ONNXRUNTIME_NODE_INSTALL !== "skip") {
    errors.push(`${file}: workflows using npm ci must skip optional ONNX Runtime CUDA downloads`);
  }
  if (file === "scheduled-updaters.yml") errors.push(...validateScheduledMiningWorkflow(workflow));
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
      if (action.startsWith("DeterminateSystems/nix-installer-action@") && step.with?.determinate !== false) {
        errors.push(`${file}:${jobName}.steps[${index}] must use upstream Nix without FlakeHub login`);
      }
    }
  }
}

const ciWorkflow = YAML.parse(readFileSync(".github/workflows/ci.yml", "utf8"));
const prPolicyWorkflow = YAML.parse(readFileSync(".github/workflows/pr-policy.yml", "utf8"));
errors.push(...validateCiTriggerWorkflows(ciWorkflow, prPolicyWorkflow));

const vitestConfig = readFileSync("vitest.config.ts", "utf8");
if (!vitestConfig.includes('include: ["src/**/*.ts", "scripts/*.mjs"]')) {
  errors.push("Vitest coverage must include all src and scripts files, including files never imported by tests");
}
const packageManifest = JSON.parse(readFileSync("package.json", "utf8"));
if (packageManifest.engines?.node !== ">=22.15.0 <25.0.0") {
  errors.push("Node engine range must match the tested Node 22/24 support contract");
}
errors.push(...validateInstallScriptPolicy(packageManifest));

const lockfile = JSON.parse(readFileSync("package-lock.json", "utf8"));
const readinessRecord = JSON.parse(readFileSync("scripts/typescript-7-readiness.json", "utf8"));
const typescriptReadiness = evaluateTypeScript7Readiness({ packageManifest, lockfile, record: readinessRecord });
errors.push(...typescriptReadiness.errors);

const skillManifest = YAML.parse(readFileSync(".opencode/skill/nix-super-skill/skill.yaml", "utf8"));
errors.push(...validateSkillManifest({
  skillManifest,
  packageManifest,
  usageExists: existsSync(".opencode/skill/nix-super-skill/USAGE.md"),
  skillMarkdown: existsSync(skillMarkdownPath) ? readFileSync(skillMarkdownPath, "utf8") : undefined,
}));

const release = JSON.parse(readFileSync("release-please-config.json", "utf8"));
if (!release["pull-request-title-pattern"] || release["pull-request-title"]) {
  errors.push("Release Please must use pull-request-title-pattern");
}
const skillExtraFile = release.packages?.["."]?.["extra-files"]?.find(
  (entry) => entry.path === ".opencode/skill/nix-super-skill/skill.yaml"
);
if (skillExtraFile?.type !== "yaml" || skillExtraFile?.jsonpath !== "$.version") {
  errors.push("Release Please must keep the packaged skill.yaml version synchronized");
}

const releaseWorkflow = YAML.parse(readFileSync(".github/workflows/release.yml", "utf8"));
errors.push(...validateReleaseWorkflow(releaseWorkflow));
errors.push(...validateChangelog(readFileSync("CHANGELOG.md", "utf8")));

if (errors.length > 0) {
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log("Repository automation configuration passed structural checks");
console.log(`TypeScript 7 readiness: ${typescriptReadiness.state} (typescript-eslint peer range ${typescriptReadiness.peerRange}, locked typescript ${typescriptReadiness.lockedVersion})`);
