const usagePath = ".opencode/skill/nix-super-skill/USAGE.md";

export function validateSkillManifest({ skillManifest, packageManifest, usageExists }) {
  const errors = [];

  if (!usageExists) {
    errors.push(`Packaged ${usagePath} must exist next to skill.yaml`);
  }
  if (skillManifest.version !== packageManifest.version) {
    errors.push("Packaged skill.yaml version must match package.json");
  }
  if (!String(skillManifest.description ?? "").includes("USAGE.md")) {
    errors.push("Packaged skill.yaml description must point to USAGE.md");
  }
  if (!packageManifest.files?.includes(usagePath)) {
    errors.push(`Package files must include ${usagePath}`);
  }

  return errors;
}
