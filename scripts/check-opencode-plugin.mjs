#!/usr/bin/env node
// Deterministic OpenCode activation proof: installs the built skill into an
// isolated HOME, runs `opencode serve`, and asserts the activation plugin
// attaches the skill (id and body) to a Nix prompt while a control prompt gets
// nothing. No LLM call is made (prompts use resume:false). Exits non-zero on
// FAIL; SKIPs cleanly when OpenCode or the build output is unavailable.

import { resolve } from "node:path";
import { runOpenCodePluginProof } from "./lib/opencode-plugin-proof.mjs";

const root = resolve(import.meta.dirname, "..");

function report(host, layer, status, detail) {
  console.log(`${status.padEnd(4)} ${host} / ${layer}: ${detail}`);
}

console.log("nix-super-skill OpenCode activation proof (no LLM calls)");
console.log(`Repository: ${root}`);
console.log("");

const summary = await runOpenCodePluginProof({ root, report });

console.log("");
console.log(`Summary: ${summary.passes} passed, ${summary.failures} failed, ${summary.skips} skipped`);
process.exitCode = summary.failures > 0 ? 1 : 0;
