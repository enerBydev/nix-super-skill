import assert from "node:assert/strict";
import test from "node:test";
import { validateSkillManifest } from "./skill-manifest-policy.mjs";

function input() {
  return {
    skillManifest: { version: "0.2.2", description: "Nix skill. Read USAGE.md for the agent contract." },
    packageManifest: { version: "0.2.2", files: ["dist", ".opencode/skill/nix-super-skill/USAGE.md"] },
    usageExists: true,
  };
}

test("accepts a synchronized, packaged usage contract", () => {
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
