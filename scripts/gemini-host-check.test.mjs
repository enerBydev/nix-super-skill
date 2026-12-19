import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import {
  SKILL_ID,
  assessAgyMcpListRun,
  assessMcpConfig,
  classifyAgyMcpList,
  isolatedEnv,
  runGeminiHostProof,
} from "./lib/gemini-host-proof.mjs";

const execPath = "/usr/bin/node";
const cliPath = "/repo/dist/cli.js";

test("classifyAgyMcpList only accepts an enabled row for the server", () => {
  assert.equal(classifyAgyMcpList("No MCP servers configured.").state, "missing");
  assert.equal(
    classifyAgyMcpList("NAME            TYPE   STATUS   COMMAND/URL\nnix-super-skill  stdio  enabled  /usr/bin/node /repo/dist/cli.js mcp").state,
    "enabled"
  );
  assert.equal(
    classifyAgyMcpList("NAME            TYPE   STATUS    COMMAND/URL\nnix-super-skill  stdio  disabled  /usr/bin/node /repo/dist/cli.js mcp").state,
    "disabled"
  );
  // Another server on the same table does not count.
  assert.equal(classifyAgyMcpList("NAME   TYPE   STATUS   COMMAND/URL\nother  stdio  enabled  /bin/true").state, "missing");
  assert.equal(classifyAgyMcpList("").state, "missing");
});

test("assessAgyMcpListRun fails a non-zero exit even when the output has an enabled row", () => {
  const enabledRow =
    "NAME             TYPE   STATUS   COMMAND/URL\nnix-super-skill  stdio  enabled  /usr/bin/node /repo/dist/cli.js mcp";
  const failed = assessAgyMcpListRun({ status: 1, output: enabledRow });
  assert.equal(failed.ok, false);
  assert.match(failed.detail, /exit 1/);
  assert.match(failed.detail, /enabled/);

  // A signal-killed process has status null and a runner error.
  const killed = assessAgyMcpListRun({ status: null, output: enabledRow, error: new Error("spawn ENOENT") });
  assert.equal(killed.ok, false);
  assert.match(killed.detail, /spawn ENOENT/);

  assert.equal(assessAgyMcpListRun({ status: 0, output: enabledRow }).ok, true);
  assert.equal(assessAgyMcpListRun({ status: 0, output: "No MCP servers configured." }).ok, false);
});

test("assessMcpConfig rejects a missing, misplaced, or disabled registration", () => {
  assert.match(assessMcpConfig({}, { execPath, cliPath }).detail, /mcpServers\.nix-super-skill is missing/);
  assert.equal(
    assessMcpConfig({ mcpServers: { [SKILL_ID]: { command: "/other/node", args: [cliPath, "mcp"] } } }, { execPath, cliPath }).ok,
    false
  );
  assert.match(
    assessMcpConfig({ mcpServers: { [SKILL_ID]: { command: execPath, args: ["/other/cli.js", "mcp"] } } }, { execPath, cliPath }).detail,
    /does not include/
  );
  assert.match(
    assessMcpConfig({ mcpServers: { [SKILL_ID]: { command: execPath, args: [cliPath] } } }, { execPath, cliPath }).detail,
    /does not end with "mcp"/
  );
  assert.match(
    assessMcpConfig({ mcpServers: { [SKILL_ID]: { command: execPath, args: [cliPath, "mcp"], disabled: true } } }, { execPath, cliPath }).detail,
    /disabled is true/
  );
});

test("assessMcpConfig accepts the installer's entry and keeps extra user fields", () => {
  const verdict = assessMcpConfig(
    { mcpServers: { [SKILL_ID]: { command: execPath, args: [cliPath, "mcp"], env: { K: "v" } } } },
    { execPath, cliPath }
  );
  assert.equal(verdict.ok, true);
  assert.match(verdict.detail, /enabled stdio server/);
});

test("isolatedEnv pins HOME, drops GEMINI_CLI_HOME, and puts node on PATH", () => {
  const previous = process.env["GEMINI_CLI_HOME"];
  process.env["GEMINI_CLI_HOME"] = "/tmp/should-not-leak";
  try {
    const env = isolatedEnv("/tmp/proof-home");
    assert.equal(env.HOME, "/tmp/proof-home");
    assert.equal(env["GEMINI_CLI_HOME"], undefined);
    assert.ok(env.PATH.split(":").includes(dirname(process.execPath)));
  } finally {
    if (previous === undefined) delete process.env["GEMINI_CLI_HOME"];
    else process.env["GEMINI_CLI_HOME"] = previous;
  }
});

test("a missing agy CLI is SKIP in the matrix and FAIL in strict mode", async () => {
  const missing = "agy-command-that-does-not-exist";
  const lenient = await runGeminiHostProof({ agy: missing, cli: "/nonexistent/x.js" });
  assert.equal(lenient.status, "SKIP");
  assert.equal(lenient.failures, 0);
  assert.equal(lenient.skips, 1);
  assert.match(lenient.checks[0].detail, /not installed/);

  const strict = await runGeminiHostProof({ agy: missing, cli: "/nonexistent/x.js", strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
  assert.equal(strict.skips, 0);
});

test("a missing build output is SKIP in the matrix and FAIL in strict mode", async () => {
  const missing = "/nonexistent/nix-super-skill-cli.js";
  // process.execPath answers --version, so the proof gets past CLI discovery.
  const lenient = await runGeminiHostProof({ agy: process.execPath, cli: missing });
  assert.equal(lenient.status, "SKIP");
  assert.match(lenient.checks[0].detail, /missing .*run npm run build/);

  const strict = await runGeminiHostProof({ agy: process.execPath, cli: missing, strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
});
