#!/usr/bin/env node
// Deterministic Codex instruction-loading proof: installs the built skill into
// an isolated HOME + CODEX_HOME, writes a project AGENTS.md sentinel, and
// asserts that `codex debug prompt-input` contains the managed AGENTS.md block
// and the project sentinel but not a control sentinel that was never written.
// No LLM call is made and no credentials are used. Exits non-zero on FAIL;
// SKIPs cleanly when Codex or the build output is unavailable, unless --strict
// (alias --require-build) is passed, in which case a missing prerequisite is a
// FAIL (used by CI, where earlier steps guarantee both).

import { resolve } from "node:path";
import { runCodexInstructionProof } from "./lib/codex-instruction-proof.mjs";

const root = resolve(import.meta.dirname, "..");
const strict = process.argv.slice(2).some((arg) => arg === "--strict" || arg === "--require-build");

function report(host, layer, status, detail) {
  console.log(`${status.padEnd(4)} ${host} / ${layer}: ${detail}`);
}

console.log("nix-super-skill Codex instruction-loading proof (no LLM calls)");
console.log(`Repository: ${root}`);
console.log("");

const summary = await runCodexInstructionProof({ root, report, strict });

console.log("");
console.log(`Summary: ${summary.passes} passed, ${summary.failures} failed, ${summary.skips} skipped`);
process.exitCode = summary.failures > 0 ? 1 : 0;
