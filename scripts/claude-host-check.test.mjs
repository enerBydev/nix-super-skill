import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  SKILL_ID,
  assessRegistration,
  classifyClaudeMcpOutput,
  decideHostOutcome,
  runClaudeHostProof,
  seededClaudeConfig,
} from "./lib/claude-host-proof.mjs";

const execPath = "/usr/bin/node";
const cliPath = "/repo/dist/cli.js";
const registered = {
  mcpServers: { [SKILL_ID]: { type: "stdio", command: execPath, args: [cliPath, "mcp"] } },
};

test("classifyClaudeMcpOutput recognizes connected, pending, not checked, timeout and spawn failure", () => {
  assert.equal(classifyClaudeMcpOutput("nix-super-skill:\n  Status: ✔ Connected\n").state, "connected");
  assert.equal(classifyClaudeMcpOutput("Status: ⏸ Pending approval (run claude to approve)").state, "not-started");
  assert.equal(classifyClaudeMcpOutput("- Not checked (folder not trusted; run `claude` here)").state, "not-started");
  const timeout = classifyClaudeMcpOutput('Status: ✘ Failed to connect\n Issue: MCP server "nix-super-skill" connection timed out after 30000ms');
  assert.equal(timeout.state, "timeout");
  assert.match(timeout.detail, /timed out/);
  assert.equal(classifyClaudeMcpOutput("Status: ✘ Failed to connect\n Issue: ENOENT: no such file or directory").state, "failed");
  assert.equal(classifyClaudeMcpOutput("").state, "unknown");
});

test("assessRegistration fails when the registration is missing", () => {
  const verdict = assessRegistration({}, { execPath, cliPath });
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /mcpServers\.nix-super-skill is missing/);
});

test("assessRegistration rejects a registration that does not point at the built server", () => {
  assert.equal(assessRegistration({ mcpServers: { [SKILL_ID]: { type: "sse" } } }, { execPath, cliPath }).ok, false);
  const wrongCommand = { mcpServers: { [SKILL_ID]: { type: "stdio", command: "/other/node", args: [cliPath, "mcp"] } } };
  assert.equal(assessRegistration(wrongCommand, { execPath, cliPath }).ok, false);
  const wrongArgs = { mcpServers: { [SKILL_ID]: { type: "stdio", command: execPath, args: ["/other/cli.js", "mcp"] } } };
  assert.match(assessRegistration(wrongArgs, { execPath, cliPath }).detail, /does not include/);
  const missingMcp = { mcpServers: { [SKILL_ID]: { type: "stdio", command: execPath, args: [cliPath] } } };
  assert.match(assessRegistration(missingMcp, { execPath, cliPath }).detail, /does not end with "mcp"/);
});

test("assessRegistration accepts the installer's stdio registration", () => {
  const verdict = assessRegistration(registered, { execPath, cliPath });
  assert.equal(verdict.ok, true);
  assert.match(verdict.detail, /stdio server running/);
});

test("seededClaudeConfig adds directory trust without dropping the MCP registration", () => {
  const project = "/tmp/project";
  const seeded = seededClaudeConfig({ ...registered, projects: { "/other": { hasTrustDialogAccepted: true } } }, project);
  assert.deepEqual(seeded.mcpServers, registered.mcpServers);
  assert.equal(seeded.projects[project].hasTrustDialogAccepted, true);
  assert.equal(seeded.projects["/other"].hasTrustDialogAccepted, true);
});

test("decideHostOutcome passes when the host spawned the server and reported Connected", () => {
  const decision = decideHostOutcome({
    registrationOk: true,
    statuses: [{ state: "connected", detail: "Connected" }],
    spawnObserved: true,
    elapsedMs: 1234,
  });
  assert.equal(decision.status, "PASS");
  assert.match(decision.detail, /Connected/);
  assert.match(decision.detail, /1234ms/);
});

test("decideHostOutcome reports TIMEOUT distinctly when the host started the server but the health check timed out", () => {
  const decision = decideHostOutcome({
    registrationOk: true,
    statuses: [
      { state: "timeout", detail: "connection timed out after 180000ms" },
      { state: "timeout", detail: "connection timed out after 180000ms" },
    ],
    spawnObserved: true,
    elapsedMs: 181_500,
  });
  assert.equal(decision.status, "TIMEOUT");
  assert.notEqual(decision.status, "PASS");
  assert.notEqual(decision.status, "FAIL");
  assert.match(decision.detail, /181500ms/);
  assert.match(decision.detail, /#184/);
});

test("decideHostOutcome fails when the host did not start the server", () => {
  const decision = decideHostOutcome({
    registrationOk: true,
    statuses: [{ state: "not-started", detail: "Not checked (folder not trusted)" }],
    spawnObserved: false,
  });
  assert.equal(decision.status, "FAIL");
  assert.match(decision.detail, /did not start the server/);
});

test("decideHostOutcome fails when the host never spawned the registered command", () => {
  const decision = decideHostOutcome({
    registrationOk: true,
    statuses: [{ state: "connected", detail: "Connected" }],
    spawnObserved: false,
  });
  assert.equal(decision.status, "FAIL");
  assert.match(decision.detail, /did not spawn/);
});

test("decideHostOutcome fails on a connect failure and on a missing registration", () => {
  assert.equal(
    decideHostOutcome({ registrationOk: true, statuses: [{ state: "failed", detail: "ENOENT" }], spawnObserved: true }).status,
    "FAIL"
  );
  assert.equal(decideHostOutcome({ registrationOk: false, statuses: [], spawnObserved: false }).status, "FAIL");
});

test("strict mode turns a missing Claude CLI into FAIL instead of SKIP", async () => {
  const missing = "claude-command-that-does-not-exist";
  const lenient = await runClaudeHostProof({ claude: missing, cli: "/nonexistent/x.js" });
  assert.equal(lenient.status, "SKIP");
  assert.equal(lenient.failures, 0);
  assert.equal(lenient.skips, 1);
  assert.match(lenient.checks[0].detail, /not installed/);

  const strict = await runClaudeHostProof({ claude: missing, cli: "/nonexistent/x.js", strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
  assert.equal(strict.skips, 0);
});

test("strict mode turns a missing build output into FAIL instead of SKIP", async () => {
  const missing = "/nonexistent/nix-super-skill-cli.js";
  const lenient = await runClaudeHostProof({ claude: process.execPath, cli: missing });
  assert.equal(lenient.status, "SKIP");
  assert.match(lenient.checks[0].detail, /missing .*run npm run build/);

  const strict = await runClaudeHostProof({ claude: process.execPath, cli: missing, strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
});

const scriptsDir = import.meta.dirname;

/**
 * Run the real standalone script from a throwaway checkout root that has no
 * dist/, with a PATH that contains either a fake claude executable or none.
 */
async function runStandalone({ flag, claudeOnPath }) {
  const root = await mkdtemp(join(tmpdir(), "claude-proof-script-"));
  try {
    await mkdir(join(root, "scripts", "lib"), { recursive: true });
    await cp(join(scriptsDir, "check-claude-host.mjs"), join(root, "scripts", "check-claude-host.mjs"));
    await cp(join(scriptsDir, "lib", "claude-host-proof.mjs"), join(root, "scripts", "lib", "claude-host-proof.mjs"));
    const bin = join(root, "bin");
    await mkdir(bin);
    if (claudeOnPath) {
      const fake = join(bin, "claude");
      await writeFile(fake, "#!/bin/sh\nexit 0\n");
      await chmod(fake, 0o755);
    }
    const result = spawnSync(
      process.execPath,
      [join(root, "scripts", "check-claude-host.mjs"), ...(flag ? [flag] : [])],
      // Only the temp bin dir: the real claude must not leak into the test.
      { env: { ...process.env, PATH: bin }, encoding: "utf8", timeout: 60_000 }
    );
    return { code: result.status, output: (result.stdout ?? "") + (result.stderr ?? "") };
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test("standalone script exits 0 and SKIPs without a build", async () => {
  const result = await runStandalone({ claudeOnPath: true });
  assert.equal(result.code, 0);
  assert.match(result.output, /SKIP Claude Code \/ host proof: missing /);
});

test("standalone script --strict exits non-zero when dist/cli.js is missing", async () => {
  const result = await runStandalone({ flag: "--strict", claudeOnPath: true });
  assert.equal(result.code, 1);
  assert.match(result.output, /FAIL Claude Code \/ host proof: missing /);
});

test("standalone script exits 0 and SKIPs when the Claude CLI is absent", async () => {
  const result = await runStandalone({ claudeOnPath: false });
  assert.equal(result.code, 0);
  assert.match(result.output, /SKIP Claude Code \/ host proof: claude CLI not installed/);
});

test("standalone script --strict exits non-zero when the Claude CLI is absent", async () => {
  const result = await runStandalone({ flag: "--strict", claudeOnPath: false });
  assert.equal(result.code, 1);
  assert.match(result.output, /FAIL Claude Code \/ host proof: claude CLI not installed/);
});
