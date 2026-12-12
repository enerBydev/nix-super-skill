import assert from "node:assert/strict";
import test from "node:test";
import { parseSkillFrontmatter, validateSkillManifest } from "./skill-manifest-policy.mjs";

const skillMarkdown = [
  "---",
  "name: nix-super-skill",
  "description: Use for Nix work - flakes, devenv, NixOS, Home Manager, packages, debugging, migration.",
  "---",
  "",
  "# Nix Super Skill",
  "",
  "Read USAGE.md for the agent contract.",
].join("\n");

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
  manifest.skillMarkdown = "---\nname: nix-super-skill\ndescription: \"\"\n---\n";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("description must be non-empty")));
});

test("parses frontmatter only from the start of the document", () => {
  assert.equal(parseSkillFrontmatter(skillMarkdown)?.name, "nix-super-skill");
  assert.equal(parseSkillFrontmatter("# Title\n\n---\nname: nix-super-skill\n---\n"), undefined);
  assert.equal(parseSkillFrontmatter("---\nname: [unclosed\n---\n"), undefined);
});
