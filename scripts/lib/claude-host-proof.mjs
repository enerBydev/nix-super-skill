// Shared implementation of the deterministic Claude Code host proof.
//
// The same code powers two entry points, so the guarantees cannot drift:
// - scripts/check-claude-host.mjs (standalone, prints PASS/TIMEOUT/FAIL/SKIP)
// - scripts/check-host-matrix.mjs (the npm run check:hosts matrix)
//
// The proof installs the built skill for Claude Code into an isolated HOME and
// CLAUDE_CONFIG_DIR (never the real ~/.claude or ~/.claude.json), pre-seeds the
// directory trust the interactive dialog would set, and lets the host itself
// start the registered stdio server (`claude mcp get` / `claude mcp list`).
// No model call and no credentials are involved.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SKILL_ID = "nix-super-skill";
// Claude Code's default MCP health-check budget (30 s) can time out under load;
// startup has been measured at 36-52 s (issue #184). MCP_TIMEOUT is a real
// Claude Code environment variable, so the proof raises the budget the same way
// a user can instead of changing the server.
export const MCP_TIMEOUT_MS = 180_000;
export const INSTALL_TIMEOUT_MS = 120_000;

const defaultRoot = resolve(import.meta.dirname, "..", "..");

export function commandExists(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 10_000 });
  return !(result.error?.code === "ENOENT");
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** POSIX shell quoting for the observation wrapper. */
export function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}

/**
 * The environment for the isolated host: the developer's own Claude/Anthropic
 * settings and MCP budgets are dropped so the proof only sees what it installs.
 */
export function isolatedEnv({ home, configDir, marker }) {
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited)) {
    if (
      key.startsWith("CLAUDE_") ||
      key.startsWith("ANTHROPIC_") ||
      key.startsWith("NIX_SUPER_SKILL_") ||
      key === "MCP_TIMEOUT" ||
      key === "MCP_CONNECT_TIMEOUT_MS"
    ) {
      delete inherited[key];
    }
  }
  return {
    ...inherited,
    HOME: home,
    CLAUDE_CONFIG_DIR: configDir,
    // Inherited by every host child, so leftover servers can be identified.
    ...(marker === undefined ? {} : { NIX_SUPER_SKILL_CLAUDE_PROOF: marker }),
  };
}

/** Run a command without throwing, capturing stdout and stderr together. */
export function runCapture(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
    error: result.error,
  };
}

/**
 * Classify the host's own report about the server. Order matters:
 * "Pending approval" and "Not checked (folder not trusted)" mean the host
 * never started the server; "Failed to connect" also contains "connect", so it
 * is checked before a bare "Connected".
 */
export function classifyClaudeMcpOutput(output) {
  const text = typeof output === "string" ? output : "";
  if (/Pending approval/i.test(text)) {
    return { state: "not-started", detail: "Pending approval (directory trust missing)" };
  }
  if (/Not checked/i.test(text)) {
    return { state: "not-started", detail: "Not checked (folder not trusted)" };
  }
  if (/Failed to connect/i.test(text)) {
    const issue = /Issue:\s*(.+)/.exec(text)?.[1]?.trim();
    if (/timed out/i.test(text)) return { state: "timeout", detail: issue ?? "connection timed out" };
    return { state: "failed", detail: issue ?? "Failed to connect" };
  }
  if (/Connected/i.test(text)) return { state: "connected", detail: "Connected" };
  const firstLines = text.trim().split(/\r?\n/).slice(0, 3).join(" | ");
  return { state: "unknown", detail: firstLines || "no output" };
}

/**
 * Check the installer's Claude registration. Project-scoped `.mcp.json` servers
 * additionally need `enabledMcpjsonServers` approval, but this proof installs
 * at global (user) scope, where only directory trust gates startup.
 */
export function assessRegistration(config, { id = SKILL_ID, execPath, cliPath } = {}) {
  const server = config?.mcpServers?.[id];
  if (server === undefined) return { ok: false, detail: `mcpServers.${id} is missing` };
  if (server.type !== "stdio") {
    return { ok: false, detail: `mcpServers.${id}.type is ${JSON.stringify(server.type)}, expected "stdio"` };
  }
  if (server.command !== execPath) {
    return { ok: false, detail: `mcpServers.${id}.command is ${JSON.stringify(server.command)}, expected ${execPath}` };
  }
  const args = Array.isArray(server.args) ? server.args : [];
  if (!args.includes(cliPath)) {
    return { ok: false, detail: `mcpServers.${id}.args does not include ${cliPath}` };
  }
  if (args.at(-1) !== "mcp") {
    return { ok: false, detail: `mcpServers.${id}.args does not end with "mcp"` };
  }
  return { ok: true, detail: `mcpServers.${id} is a stdio server running ${execPath} ${cliPath} mcp` };
}

/**
 * Add the directory trust the interactive dialog would set. Only
 * `projects.<cwd>.hasTrustDialogAccepted` is seeded: the install is user scope,
 * so there is no project `.mcp.json` to approve through enabledMcpjsonServers.
 */
export function seededClaudeConfig(config, projectDir) {
  const projects = { ...(config?.projects ?? {}) };
  projects[projectDir] = { ...(projects[projectDir] ?? {}), hasTrustDialogAccepted: true };
  return { ...config, projects };
}

/**
 * Decide the proof's outcome from the host's reports. PASS needs the host to
 * have spawned the server and reported Connected; a health-check timeout after
 * a spawn is TIMEOUT (not PASS, not a plain FAIL); anything else is FAIL.
 */
export function decideHostOutcome({ registrationOk, statuses = [], spawnObserved = false, elapsedMs = 0 }) {
  if (!registrationOk) {
    return { status: "FAIL", detail: "the registration is missing or does not point at the built server" };
  }
  const notStarted = statuses.find((entry) => entry.state === "not-started");
  if (notStarted) {
    return { status: "FAIL", detail: `the host did not start the server: ${notStarted.detail}` };
  }
  if (!spawnObserved) {
    return { status: "FAIL", detail: "the host did not spawn the registered server (no invocation was observed)" };
  }
  const broken = statuses.find((entry) => entry.state === "failed" || entry.state === "unknown");
  if (broken) {
    return { status: "FAIL", detail: `the host reported ${broken.state}: ${broken.detail}` };
  }
  const timedOut = statuses.find((entry) => entry.state === "timeout");
  if (timedOut) {
    return {
      status: "TIMEOUT",
      detail:
        `the host started the server but its health check timed out after ${elapsedMs}ms (` +
        timedOut.detail +
        "); see issue #184 (the default 30 s budget is too short under load)",
    };
  }
  if (statuses.length > 0 && statuses.every((entry) => entry.state === "connected")) {
    return { status: "PASS", detail: `the host started the server and completed the MCP handshake (Connected) after ${elapsedMs}ms` };
  }
  return { status: "FAIL", detail: `unexpected host status: ${statuses.map((entry) => entry.state).join(", ") || "none"}` };
}

/**
 * A shim that records the command line the host executed, then execs the real
 * server. Claude Code is given this as the registered command, so a log entry
 * proves the host spawned OUR server and not merely that an entry exists.
 */
export async function writeObservationWrapper(path, { log, execPath }) {
  const lines = [
    "#!/bin/sh",
    "# Records the host's spawn of the registered MCP server, then runs it.",
    `{ printf '%s' 'exec: '${shellQuote(execPath)}; for a in "$@"; do printf ' %s' "$a"; done; printf '\\n'; } >> ${shellQuote(log)}`,
    `exec ${shellQuote(execPath)} "$@"`,
    "",
  ];
  await writeFile(path, lines.join("\n"), { mode: 0o755 });
  await chmod(path, 0o755);
}

/**
 * Kill servers the host might have left behind. They inherit the unique proof
 * marker, so /proc/<pid>/environ identifies them exactly. Non-Linux platforms
 * have no /proc and rely on the host reaping its own children.
 */
export async function killLeftoverProcesses(marker) {
  let entries;
  try {
    entries = await readdir("/proc");
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      const environ = await readFile(`/proc/${entry}/environ`, "utf8");
      if (environ.includes(marker)) process.kill(Number(entry), "SIGKILL");
    } catch {
      // The process exited, or it belongs to another user.
    }
  }
}

/**
 * Run the whole proof. The report callback receives
 * (host, layer, status, detail) exactly like the host matrix reporter.
 * Statuses are PASS, TIMEOUT, FAIL, SKIP and INFO.
 * Returns { status, passes, failures, timeouts, skips, checks, evidence }.
 */
export async function runClaudeHostProof(options = {}) {
  const {
    root = defaultRoot,
    cli = join(root, "dist", "cli.js"),
    report = () => {},
    claude = "claude",
    // Strict mode is for CI, where a preceding step guarantees the build and
    // the CLI: a missing prerequisite is then a broken pipeline, not a skip.
    strict = false,
    mcpTimeoutMs = MCP_TIMEOUT_MS,
  } = options;
  const host = "Claude Code";
  const checks = [];
  const record = (layer, status, detail) => {
    checks.push({ host, layer, status, detail });
    report(host, layer, status, detail);
  };
  const finish = (evidence) => {
    const count = (status) => checks.filter((check) => check.status === status).length;
    const passes = count("PASS");
    const failures = count("FAIL");
    const timeouts = count("TIMEOUT");
    const skips = count("SKIP");
    const status = failures > 0 ? "FAIL" : timeouts > 0 ? "TIMEOUT" : skips > 0 && passes === 0 ? "SKIP" : "PASS";
    return { status, passes, failures, timeouts, skips, checks, evidence };
  };

  if (!commandExists(claude)) {
    record("host proof", strict ? "FAIL" : "SKIP", `${claude} CLI not installed; install Claude Code to run this proof`);
    return finish(undefined);
  }
  if (!existsSync(cli)) {
    record("host proof", strict ? "FAIL" : "SKIP", `missing ${cli}; run npm run build first`);
    return finish(undefined);
  }

  const base = await mkdtemp(join(tmpdir(), "nix-super-skill-claude-"));
  const home = join(base, "home");
  const configDir = join(home, ".claude");
  const project = join(base, "project");
  const configPath = join(configDir, ".claude.json");
  const spawnLog = join(base, "server-spawn.log");
  const env = isolatedEnv({ home, configDir, marker: base });
  try {
    await mkdir(home, { recursive: true });
    await mkdir(project, { recursive: true });

    const installed = runCapture(process.execPath, [cli, "install", "--host", "claude"], {
      cwd: project,
      env,
      timeout: INSTALL_TIMEOUT_MS,
    });
    if (installed.status !== 0) {
      record("install", "FAIL", `nix-super-skill install --host claude failed: ${installed.output || errorMessage(installed.error)}`);
      return finish(undefined);
    }
    record("install", "PASS", `nix-super-skill install --host claude (global) wrote ${configPath} and the skill files`);

    let config;
    try {
      config = JSON.parse(await readFile(configPath, "utf8"));
    } catch (error) {
      record("registration", "FAIL", `could not read ${configPath}: ${errorMessage(error)}`);
      return finish(undefined);
    }
    const registration = assessRegistration(config, { execPath: process.execPath, cliPath: cli });
    record("registration", registration.ok ? "PASS" : "FAIL", registration.detail);
    if (!registration.ok) return finish(undefined);

    // Pre-seed the host's own trust state exactly as the interactive dialog
    // would. This is stated as pre-seeded: no user clicked anything.
    config = seededClaudeConfig(config, project);
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
    record(
      "trust",
      "INFO",
      `pre-seeded projects[${project}].hasTrustDialogAccepted = true in the isolated ${configPath} (this is what the interactive trust dialog would set; nothing was clicked and the real ~/.claude.json is untouched)`
    );

    // Point the registration at a recording shim that execs the real server,
    // so the host's spawn can be observed and reported verbatim.
    const wrapper = join(base, "observe-server.sh");
    await writeObservationWrapper(wrapper, { log: spawnLog, execPath: process.execPath });
    config.mcpServers[SKILL_ID].command = wrapper;
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
    record("observation", "INFO", `temporarily wrapped the registered command to record the host's spawn; the wrapper execs ${process.execPath}`);

    const hostEnv = { ...env, MCP_TIMEOUT: String(mcpTimeoutMs) };
    // One host invocation may wait for the raised health check plus startup.
    const hostRunTimeoutMs = mcpTimeoutMs + 90_000;
    const statuses = [];
    for (const args of [["mcp", "get", SKILL_ID], ["mcp", "list"]]) {
      const started = Date.now();
      const result = runCapture(claude, args, { cwd: project, env: hostEnv, timeout: hostRunTimeoutMs });
      const elapsedMs = Date.now() - started;
      const classification = classifyClaudeMcpOutput(result.output);
      const errorSuffix = result.error ? ` (runner error: ${errorMessage(result.error)})` : "";
      statuses.push({ ...classification, elapsedMs });
      record(`claude ${args.join(" ")}`, "INFO", `${classification.state}: ${classification.detail} (${elapsedMs}ms)${errorSuffix}`);
    }

    const observed = existsSync(spawnLog)
      ? (await readFile(spawnLog, "utf8")).trim().split(/\r?\n/).filter((line) => line.length > 0)
      : [];
    const spawnObserved = observed.length > 0;
    record(
      "host spawn",
      spawnObserved ? "PASS" : "FAIL",
      spawnObserved
        ? `observed ${observed.length} host spawn(s); command line: ${observed.at(-1)}`
        : "the host never executed the registered command"
    );

    // The slowest host invocation is the timed-out one when a timeout happened.
    const elapsedMs = Math.max(0, ...statuses.map((entry) => entry.elapsedMs));
    const decision = decideHostOutcome({ registrationOk: registration.ok, statuses, spawnObserved, elapsedMs });
    record("host proof", decision.status, decision.detail);

    return finish({
      configPath,
      observed,
      statuses: statuses.map(({ state, detail, elapsedMs }) => ({ state, detail, elapsedMs })),
      decision,
    });
  } catch (error) {
    record("host proof", "FAIL", "unexpected error: " + errorMessage(error));
    return finish(undefined);
  } finally {
    await killLeftoverProcesses(base);
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
