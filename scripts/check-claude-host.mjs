#!/usr/bin/env node
// Deterministic Claude Code host proof: installs the built skill into an
// isolated HOME and CLAUDE_CONFIG_DIR, pre-seeds the directory trust the
// interactive dialog would set, and asserts the host itself starts the
// registered stdio server (`claude mcp get` / `claude mcp list` with a raised
// MCP_TIMEOUT). No LLM call is made and no credentials are used. Exits 0 on
// PASS/SKIP, 1 on FAIL, and 2 on TIMEOUT (the host started the server but the
// health check timed out, see issue #184); SKIPs cleanly when Claude Code or
// the build output is unavailable, unless --strict (alias --require-build) is
// passed, in which case a missing prerequisite is a FAIL (used by CI, where
// earlier steps guarantee both).

import { resolve } from "node:path";
import { runClaudeHostProof } from "./lib/claude-host-proof.mjs";

const root = resolve(import.meta.dirname, "..");
const strict = process.argv.slice(2).some((arg) => arg === "--strict" || arg === "--require-build");

function report(host, layer, status, detail) {
  console.log(`${status.padEnd(4)} ${host} / ${layer}: ${detail}`);
}

console.log("nix-super-skill Claude Code host proof (no LLM calls)");
console.log(`Repository: ${root}`);
console.log("");

const summary = await runClaudeHostProof({ root, report, strict });

console.log("");
console.log(
  `Summary: ${summary.passes} passed, ${summary.failures} failed, ${summary.timeouts} timed out, ${summary.skips} skipped`
);
process.exitCode = summary.failures > 0 ? 1 : summary.timeouts > 0 ? 2 : 0;
