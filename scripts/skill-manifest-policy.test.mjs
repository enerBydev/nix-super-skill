import assert from "node:assert/strict";
import test from "node:test";
import { validateSkillManifest } from "./skill-manifest-policy.mjs";

function manifests() {
  return [
    { version: "0.2.2", description: "Nix skill. Read USAGE.md for the agent contract." },
    { version: "0.2.2", files: ["dist", ".opencode/skill/nix-super-skill/USAGE.md"] },
  ];
}

test("accepts a synchronized, packaged usage contract", () => {
  assert.deepEqual(validateSkillManifest(...manifests()), []);
});

test("rejects a stale skill version", () => {
  const [skill, pkg] = manifests();
  skill.version = "0.1.0";
  assert.ok(validateSkillManifest(skill, pkg).some((error) => error.includes("version must match")));
});

test("rejects a manifest that does not point to USAGE.md", () => {
  const [skill, pkg] = manifests();
  skill.description = "Nix skill";
  assert.ok(validateSkillManifest(skill, pkg).some((error) => error.includes("must point to USAGE.md")));
});

test("rejects a package that omits USAGE.md", () => {
  const [skill, pkg] = manifests();
  pkg.files = ["dist"];
  assert.ok(validateSkillManifest(skill, pkg).some((error) => error.includes("must include")));
});
