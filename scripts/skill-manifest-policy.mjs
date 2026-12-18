import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";

export const skillId = "nix-super-skill";
export const usagePath = ".opencode/skill/nix-super-skill/USAGE.md";
export const skillMarkdownPath = ".opencode/skills/nix-super-skill/SKILL.md";

/** Hard ceiling for SKILL.md; the whole file is injected into an agent's context. */
export const SKILL_MARKDOWN_MAX_BYTES = 2500;

/** The tool-first rule replaces the old CLI-first sentence; this phrase must never come back. */
export const FORBIDDEN_SKILL_PHRASE = "Prefer the `nix` CLI";

/**
 * One row per host in the SKILL.md naming table. Verified hosts were checked
 * against the real host; unverified rows must say "expected" instead.
 */
export const HOST_NAME_EXPECTATIONS = [
  { host: "codex", label: "Codex / generic MCP", verified: true },
  { host: "opencode", label: "OpenCode (direct)", verified: true },
  { host: "opencode-codemode", label: "OpenCode Code Mode", verified: true },
  { host: "claude-code", label: "Claude Code", verified: false },
  { host: "gemini", label: "Gemini CLI", verified: false },
];

/**
 * Tool inventory mirrored from the Tool name fields in src/skills/<area>/tools/*.ts.
 * liveToolInventory() derives the same list from the sources, so a renamed tool
 * cannot leave SKILL.md or this snapshot stale.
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
  "nix.direnv.generate",
  "nix.direnv.status",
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

/** Canonical tool names declared by the Tool definitions under src/skills. */
export function liveToolInventory(root = "src/skills") {
  const names = new Set();
  for (const area of readdirSync(root)) {
    const toolsDir = join(root, area, "tools");
    let files;
    try {
      files = readdirSync(toolsDir);
    } catch {
      continue;
    }
    for (const file of files.filter((name) => name.endsWith(".ts") && name !== "index.ts")) {
      const source = readFileSync(join(toolsDir, file), "utf8");
      for (const match of source.matchAll(/name: "(nix\.[a-z0-9.]+)"/g)) names.add(match[1]);
    }
  }
  return [...names].sort();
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
    case "gemini":
      // Gemini assigns every MCP tool the FQN mcp_<server>_<tool>, keeping dots.
      return `mcp_${skillId}_${canonicalName}`;
    default:
      throw new Error(`unknown host ${host}`);
  }
}

/**
 * Rows of the host naming table as trimmed cells. Only rows between a markdown
 * table header whose first cell is "Host" and the next non-table line count;
 * prose that merely mentions a host or tool name is ignored.
 */
export function parseHostNameTable(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => /^\|\s*Host\s*\|/i.test(line.trim()));
  if (headerIndex < 0) return [];
  const rows = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (!line.trim().startsWith("|")) break;
    const cells = line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return rows;
}

/** Underscore tool identifiers quoted in the markdown, e.g. nix-super-skill_nix_eval. */
export function nixToolExamples(markdown) {
  return [...new Set(markdown.match(/nix_[a-z0-9_]+/g) ?? [])];
}

/** Dotted canonical tool names, e.g. nix.eval, or wildcards like nix.devenv.*. */
export function dottedToolExamples(markdown) {
  return [...new Set(markdown.match(/\bnix\.[a-z0-9*]+(?:\.[a-z0-9*]+)*/g) ?? [])];
}

/**
 * Gemini fully qualified MCP tool examples, e.g. mcp_nix-super-skill_nix.eval.
 * They are extracted separately because the underscore before nix. is a word
 * character, so dottedToolExamples never sees them.
 */
export function geminiToolExamples(markdown) {
  return [...new Set(markdown.match(/mcp_nix-super-skill_nix\.[a-z0-9]+(?:\.[a-z0-9]+)*/g) ?? [])];
}

/** Maps a host-prefixed example back to the canonical tool name, or undefined when it names no tool. */
export function canonicalToolForExample(example, inventory = TOOL_INVENTORY) {
  const flat = example
    .replace(/^nix-super-skill_/, "")
    .replace(/^mcp__nix-super-skill__/, "")
    .replace(/^mcp_nix-super-skill_/, "");
  // Gemini keeps the dotted tool name after the server prefix; other hosts flatten it.
  return inventory.find((name) => name === flat || name.replaceAll(".", "_") === flat);
}

/** Whether a dotted name (with `*` wildcards) names at least one inventory tool. */
export function dottedNameInInventory(name, inventory = TOOL_INVENTORY) {
  const pattern = new RegExp(
    `^${name
      .split(".")
      .map((segment) => (segment === "*" ? ".*" : segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
      .join("\\.")}$`
  );
  return inventory.some((tool) => pattern.test(tool));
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

  const tableRows = parseHostNameTable(markdown);
  for (const { host, label, verified } of HOST_NAME_EXPECTATIONS) {
    const row = tableRows.find((cells) => cells[0]?.includes(label));
    if (!row) {
      errors.push(`${skillMarkdownPath} host naming table is missing the ${label} row`);
      continue;
    }
    const toolName = hostToolName("nix.eval", host);
    if (!row.slice(1).some((cell) => cell.includes(toolName))) {
      errors.push(`${skillMarkdownPath} host naming table row ${label} must name ${toolName}`);
    }
    if (!verified && !/expected/i.test(row.join(" | "))) {
      errors.push(`${skillMarkdownPath} host naming table row ${label} is unverified and must say expected`);
    }
  }

  for (const name of dottedToolExamples(markdown)) {
    if (!dottedNameInInventory(name, inventory)) {
      errors.push(`${skillMarkdownPath} references ${name}, which is not in the tool inventory`);
    }
  }
  for (const example of nixToolExamples(markdown)) {
    if (!canonicalToolForExample(example, inventory)) {
      errors.push(`${skillMarkdownPath} references ${example}, which is not in the tool inventory`);
    }
  }
  for (const example of geminiToolExamples(markdown)) {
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
    errors.push(...validateSkillMarkdown(skillMarkdown, { inventory: toolInventory }));
  }

  return errors;
}