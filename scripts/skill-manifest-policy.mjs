import YAML from "yaml";

export const skillId = "nix-super-skill";
export const usagePath = ".opencode/skill/nix-super-skill/USAGE.md";
export const skillMarkdownPath = ".opencode/skills/nix-super-skill/SKILL.md";

/** Hard ceiling for SKILL.md; the whole file is injected into an agent's context. */
export const SKILL_MARKDOWN_MAX_BYTES = 2500;

/** The tool-first rule replaces the old CLI-first sentence; this phrase must never come back. */
export const FORBIDDEN_SKILL_PHRASE = "Prefer the `nix` CLI";

/** Hosts rename the same MCP tool; the table documents each verified naming scheme. */
export const HOST_NAME_TABLE_ROWS = [
  "nix.eval",
  "nix-super-skill_nix_eval",
  'tools["nix-super-skill"].nix_eval',
  "mcp__nix-super-skill__nix_eval",
];

/**
 * Tool inventory mirrored from the Tool name fields in src/skills/<area>/tools/*.ts.
 * skill-manifest-policy.test.mjs derives the live list from those sources and
 * fails when this snapshot drifts, so a renamed tool cannot leave SKILL.md stale.
 */
export const TOOL_INVENTORY = [
  "nix.build",
  "nix.develop",
  "nix.doctor",
  "nix.eval",
  "nix.option",
  "nix.run",
  "nix.search",
  "nix.devenv.export",
  "nix.devenv.generate",
  "nix.devenv.shell",
  "nix.devenv.up",
  "nix.devenv.validate",
  "nix.flake.check",
  "nix.flake.init",
  "nix.flake.lock",
  "nix.flake.show",
  "nix.flake.template",
  "nix.flake.update",
  "nix.hm.generate",
  "nix.hm.news",
  "nix.hm.switch",
  "nix.knowledge.example",
  "nix.knowledge.graph",
  "nix.knowledge.query",
  "nix.nixos.hardware",
  "nix.nixos.module.gen",
  "nix.nixos.option",
  "nix.nixos.rebuild",
  "nix.nixos.test",
  "nix.pipeline.list",
  "nix.pipeline.run",
];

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

/** Tool names a host may show for one canonical tool, given its server namespace. */
export function hostToolName(canonicalName, host) {
  const flat = canonicalName.replaceAll(".", "_");
  switch (host) {
    case "codex":
      return canonicalName;
    case "opencode":
      return `${skillId}_${flat}`;
    case "opencode-codemode":
      return `tools["${skillId}"].${flat}`;
    case "claude-code":
      return `mcp__${skillId}__${flat}`;
    default:
      throw new Error(`unknown host ${host}`);
  }
}

/** Every nix_* identifier quoted in the markdown, e.g. nix-super-skill_nix_eval or nix_develop. */
export function nixToolExamples(markdown) {
  return [...new Set(markdown.match(/nix_[a-z0-9_]+/g) ?? [])];
}

/** Maps a host-prefixed example back to the canonical tool name, or undefined when it names no tool. */
export function canonicalToolForExample(example, inventory = TOOL_INVENTORY) {
  const flat = example.replace(/^nix-super-skill_/, "").replace(/^mcp__nix-super-skill__/, "");
  return inventory.find((name) => name.replaceAll(".", "_") === flat);
}

export function validateSkillMarkdown(markdown, { inventory = TOOL_INVENTORY } = {}) {
  const errors = [];
  if (typeof markdown !== "string") return [`Packaged ${skillMarkdownPath} must exist`];

  const bytes = Buffer.byteLength(markdown, "utf8");
  if (bytes > SKILL_MARKDOWN_MAX_BYTES) {
    errors.push(`${skillMarkdownPath} is ${bytes} bytes, over the ${SKILL_MARKDOWN_MAX_BYTES}-byte budget`);
  }
  if (markdown.includes(FORBIDDEN_SKILL_PHRASE)) {
    errors.push(`${skillMarkdownPath} must not tell agents to ${FORBIDDEN_SKILL_PHRASE} - Nix tools come first`);
  }
  for (const row of HOST_NAME_TABLE_ROWS) {
    if (!markdown.includes(row)) errors.push(`${skillMarkdownPath} host naming table must include ${row}`);
  }
  for (const example of nixToolExamples(markdown)) {
    if (!canonicalToolForExample(example, inventory)) {
      errors.push(`${skillMarkdownPath} references ${example}, which is not in the tool inventory`);
    }
  }
  return errors;
}

export function validateSkillManifest({ skillManifest, packageManifest, usageExists, skillMarkdown, toolInventory }) {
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
    errors.push(...validateSkillMarkdown(skillMarkdown, toolInventory ? { inventory: toolInventory } : {}));
  }

  return errors;
}
