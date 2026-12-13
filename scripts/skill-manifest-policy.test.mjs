import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  HOST_NAME_TABLE_ROWS,
  SKILL_MARKDOWN_MAX_BYTES,
  TOOL_INVENTORY,
  canonicalToolForExample,
  hostToolName,
  nixToolExamples,
  parseSkillFrontmatter,
  validateSkillManifest,
  validateSkillMarkdown,
} from "./skill-manifest-policy.mjs";

const skillMarkdown = [
  "---",
  "name: nix-super-skill",
  "description: Use for Nix work - flakes, devenv, NixOS, Home Manager, packages, debugging, migration.",
  "---",
  "",
  "# Nix Super Skill",
  "",
  "Read USAGE.md for the agent contract.",
  "",
  "| Codex | nix.eval | OpenCode | nix-super-skill_nix_eval | Code Mode | tools[\"nix-super-skill\"].nix_eval |",
  "| Claude Code | mcp__nix-super-skill__nix_eval (expected, not verified here) |",
].join("\n");

/** Canonical tool names declared by the Tool definitions in src/skills. */
function liveToolInventory() {
  const names = new Set();
  const skills = "src/skills";
  for (const area of readdirSync(skills)) {
    const toolsDir = join(skills, area, "tools");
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

function input() {
  return {
    skillManifest: { version: "0.2.2", description: "Nix skill. Read USAGE.md for the agent contract." },
    packageManifest: {
      version: "0.2.2",
      files: ["dist", ".opencode/skill/nix-super-skill/USAGE.md", ".opencode/skills/nix-super-skill/SKILL.md"],
    },
    usageExists: true,
    skillMarkdown,
  };
}

test("accepts a synchronized, packaged usage contract and SKILL.md", () => {
  assert.deepEqual(validateSkillManifest(input()), []);
});

test("static tool inventory matches the Tool definitions under src/skills", () => {
  assert.deepEqual([...TOOL_INVENTORY].sort(), liveToolInventory());
});

test("host naming rows resolve to real tools for every host", () => {
  const hosts = ["codex", "opencode", "opencode-codemode", "claude-code"];
  assert.deepEqual(hosts.map((host) => hostToolName("nix.eval", host)), HOST_NAME_TABLE_ROWS);
  for (const row of HOST_NAME_TABLE_ROWS) {
    const example = row.match(/nix_[a-z0-9_]+/)?.[0];
    if (example) assert.equal(canonicalToolForExample(example), "nix.eval");
    else assert.ok(TOOL_INVENTORY.includes(row));
  }
  assert.throws(() => hostToolName("nix.eval", "unknown-host"));
});

test("extracts unique nix_* examples from markdown", () => {
  assert.deepEqual(nixToolExamples("nix_develop and nix_develop, nix-super-skill_nix_eval"), [
    "nix_develop",
    "nix_eval",
  ]);
});

test("rejects the CLI-first instruction", () => {
  const errors = validateSkillMarkdown(skillMarkdown + "\nPrefer the \`nix\` CLI for ordinary Nix work.\n");
  assert.ok(errors.some((error) => error.includes("must not tell agents")));
});

test("requires every host naming table row", () => {
  for (const row of HOST_NAME_TABLE_ROWS) {
    const errors = validateSkillMarkdown(skillMarkdown.replace(row, "nix_eval"));
    assert.ok(errors.some((error) => error.includes(row)), row);
  }
});

test("rejects nix_* examples that name no real tool", () => {
  const errors = validateSkillMarkdown(skillMarkdown + "\nCall nix_frobnicate for this.\n");
  assert.ok(errors.some((error) => error.includes("nix_frobnicate")));
});

test("enforces the SKILL.md size budget", () => {
  assert.deepEqual(validateSkillMarkdown(skillMarkdown), []);
  const oversized = skillMarkdown + "\n" + "x".repeat(SKILL_MARKDOWN_MAX_BYTES);
  assert.ok(validateSkillMarkdown(oversized).some((error) => error.includes("over the")));
});

test("rejects a missing USAGE.md file", () => {
  const manifest = input();
  manifest.usageExists = false;
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must exist")));
});

test("rejects a stale skill version", () => {
  const manifest = input();
  manifest.skillManifest.version = "0.1.0";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("version must match")));
});

test("rejects a manifest that does not point to USAGE.md", () => {
  const manifest = input();
  manifest.skillManifest.description = "Nix skill";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must point to USAGE.md")));
});

test("rejects a package that omits USAGE.md", () => {
  const manifest = input();
  manifest.packageManifest.files = ["dist"];
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must include")));
});

test("rejects a package that omits SKILL.md", () => {
  const manifest = input();
  manifest.packageManifest.files = ["dist", ".opencode/skill/nix-super-skill/USAGE.md"];
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("SKILL.md")));
});

test("rejects a missing SKILL.md file", () => {
  const manifest = input();
  manifest.skillMarkdown = undefined;
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("SKILL.md must exist")));
});

test("rejects SKILL.md without frontmatter", () => {
  const manifest = input();
  manifest.skillMarkdown = "# Nix Super Skill\n\nNo frontmatter here.\n";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("frontmatter")));
});

test("rejects SKILL.md frontmatter with a different name", () => {
  const manifest = input();
  manifest.skillMarkdown = skillMarkdown.replace("name: nix-super-skill", "name: other-skill");
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("name must be")));
});

test("rejects SKILL.md frontmatter with an empty description", () => {
  const manifest = input();
  manifest.skillMarkdown = '---\nname: nix-super-skill\ndescription: ""\n---\n';
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("description must be non-empty")));
});

test("parses frontmatter only from the start of the document", () => {
  assert.equal(parseSkillFrontmatter(skillMarkdown)?.name, "nix-super-skill");
  assert.equal(parseSkillFrontmatter("# Title\n\n---\nname: nix-super-skill\n---\n"), undefined);
  assert.equal(parseSkillFrontmatter("---\nname: [unclosed\n---\n"), undefined);
});
