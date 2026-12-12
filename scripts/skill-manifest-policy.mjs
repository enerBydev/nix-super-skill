import YAML from "yaml";

export const skillId = "nix-super-skill";
export const usagePath = ".opencode/skill/nix-super-skill/USAGE.md";
export const skillMarkdownPath = ".opencode/skills/nix-super-skill/SKILL.md";

export function parseSkillFrontmatter(markdown) {
  if (typeof markdown !== "string") return undefined;
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return undefined;
  try {
    const frontmatter = YAML.parse(match[1]);
    return frontmatter && typeof frontmatter === "object" && !Array.isArray(frontmatter) ? frontmatter : undefined;
  } catch {
    return undefined;
  }
}

export function validateSkillManifest({ skillManifest, packageManifest, usageExists, skillMarkdown }) {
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
  if (!packageManifest.files?.includes(skillMarkdownPath)) {
    errors.push(`Package files must include ${skillMarkdownPath}`);
  }
  if (typeof skillMarkdown !== "string") {
    errors.push(`Packaged ${skillMarkdownPath} must exist`);
  } else {
    const frontmatter = parseSkillFrontmatter(skillMarkdown);
    if (!frontmatter) {
      errors.push(`${skillMarkdownPath} must start with parseable YAML frontmatter`);
    } else {
      if (frontmatter.name !== skillId) {
        errors.push(`${skillMarkdownPath} frontmatter name must be ${skillId}`);
      }
      if (!String(frontmatter.description ?? "").trim()) {
        errors.push(`${skillMarkdownPath} frontmatter description must be non-empty`);
      }
    }
  }

  return errors;
}
