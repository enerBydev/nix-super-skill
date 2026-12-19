// Shared implementation of the deterministic Gemini host proof.
//
// agy (Google Antigravity, the current Gemini agent CLI) reads MCP servers
// from <gemini dir>/config/mcp_config.json. `agy mcp list` is a local command
// that needs no OAuth and no model turn, so it is the evidence boundary: the
// proof installs the built skill into an isolated HOME, then asserts that the
// host itself lists the registered server as enabled.
//
// No model call and no credentials are involved. Skill discovery, GEMINI.md
// loading and actually connecting to the MCP server need an authenticated
// session and are NOT covered by this proof.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SKILL_ID = "nix-super-skill";
export const INSTALL_TIMEOUT_MS = 120_000;

const defaultRoot = resolve(import.meta.dirname, "..", "..");

export function commandExists(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 10_000 });
  return !(result.error?.code === "ENOENT");
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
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
 * The environment for the isolated host: HOME points at the throwaway tree,
 * GEMINI_CLI_HOME is dropped (the installer honors it but agy 1.6.1 reads
 * ~/.gemini regardless, so leaving it set would split the proof across two
 * directories), and the node directory is on PATH so the registered command
 * is resolvable like a normal install.
 */
export function isolatedEnv(home) {
  const inherited = { ...process.env };
  delete inherited["GEMINI_CLI_HOME"];
  for (const key of Object.keys(inherited)) {
    if (key.startsWith("NIX_SUPER_SKILL_")) delete inherited[key];
  }
  return {
    ...inherited,
    HOME: home,
    PATH: [dirname(process.execPath), inherited["PATH"]].filter(Boolean).join(":"),
  };
}

/**
 * Classify `agy mcp list` output. The output is a table:
 *   NAME  TYPE  STATUS  COMMAND/URL
 * A server counts only when its row exists and STATUS is "enabled": agy keeps
 * disabled servers in the list (`agy mcp disable`), so presence alone is not
 * enough. The empty state is "No MCP servers configured."
 */
export function classifyAgyMcpList(output, id = SKILL_ID) {
  const text = typeof output === "string" ? output : "";
  const row = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith(id + " ") || line.startsWith(id + "\t"));
  if (row === undefined) return { state: "missing", detail: `the server is not listed: ${text || "no output"}` };
  const fields = row.split(/\s+/);
  const status = fields[2] ?? "unknown";
  return { state: status, detail: row };
}

/**
 * Classify one `agy mcp list` run. An enabled row alone is not enough: the
 * process must have exited 0 without a runner error, otherwise its output may
 * be stale or partial and the check must not pass. The process diagnostics are
 * kept in the detail either way.
 */
export function assessAgyMcpListRun(result, id = SKILL_ID) {
  const classification = classifyAgyMcpList(result?.output, id);
  if (result?.error !== undefined || result?.status !== 0) {
    const diagnostics = result?.error
      ? `runner error: ${errorMessage(result.error)}`
      : `exit ${result?.status ?? "without a status"}`;
    return { ok: false, state: classification.state, detail: `${classification.detail} (${diagnostics})` };
  }
  return { ok: classification.state === "enabled", state: classification.state, detail: classification.detail };
}

/**
 * Check the installer's mcp_config.json registration: the entry must launch
 * the built CLI and must not be disabled (agy treats disabled:true as off).
 * Extra user fields are allowed because the merge preserves them.
 */
export function assessMcpConfig(config, { id = SKILL_ID, execPath, cliPath } = {}) {
  const server = config?.mcpServers?.[id];
  if (server === undefined) return { ok: false, detail: `mcpServers.${id} is missing` };
  if (server.command !== execPath) {
    return { ok: false, detail: `mcpServers.${id}.command is ${JSON.stringify(server.command)}, expected ${execPath}` };
  }
  const args = Array.isArray(server.args) ? server.args : [];
  if (!args.includes(cliPath)) return { ok: false, detail: `mcpServers.${id}.args does not include ${cliPath}` };
  if (args.at(-1) !== "mcp") return { ok: false, detail: `mcpServers.${id}.args does not end with "mcp"` };
  if (server.disabled === true) return { ok: false, detail: `mcpServers.${id}.disabled is true, so agy would not use it` };
  return { ok: true, detail: `mcpServers.${id} is an enabled stdio server running ${execPath} ${cliPath} mcp` };
}

/**
 * Run the whole proof. The report callback receives
 * (host, layer, status, detail) exactly like the host matrix reporter.
 * Statuses are PASS, FAIL, SKIP and INFO.
 * Returns { status, passes, failures, timeouts, skips, checks, evidence }.
 */
export async function runGeminiHostProof(options = {}) {
  const {
    root = defaultRoot,
    cli = join(root, "dist", "cli.js"),
    report = () => {},
    agy = "agy",
    // Strict mode is for CI, where a preceding step guarantees the build and
    // the CLI: a missing prerequisite is then a broken pipeline, not a skip.
    strict = false,
  } = options;
  const host = "Gemini";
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

  if (!commandExists(agy)) {
    record("host proof", strict ? "FAIL" : "SKIP", `${agy} CLI not installed; install agy to run this proof`);
    return finish(undefined);
  }
  if (!existsSync(cli)) {
    record("host proof", strict ? "FAIL" : "SKIP", `missing ${cli}; run npm run build first`);
    return finish(undefined);
  }

  const version = runCapture(agy, ["--version"]).output.split("\n")[0] || "unknown version";
  const base = await mkdtemp(join(tmpdir(), "nix-super-skill-gemini-"));
  const home = join(base, "home");
  const project = join(base, "project");
  const configPath = join(home, ".gemini", "config", "mcp_config.json");
  const env = isolatedEnv(home);
  try {
    await mkdir(home, { recursive: true });
    await mkdir(project, { recursive: true });

    const before = runCapture(agy, ["mcp", "list"], { cwd: project, env, timeout: 60_000 });
    record(
      "baseline",
      before.status === 0 ? "INFO" : "FAIL",
      `agy mcp list before install: ${before.output || "(no output)"}`
    );

    const installed = runCapture(process.execPath, [cli, "install", "--host", "gemini"], {
      cwd: project,
      env,
      timeout: INSTALL_TIMEOUT_MS,
    });
    if (installed.status !== 0) {
      record("install", "FAIL", `nix-super-skill install --host gemini failed: ${installed.output || errorMessage(installed.error)}`);
      return finish(undefined);
    }
    record("install", "PASS", `nix-super-skill install --host gemini wrote ${configPath}`);

    let config;
    try {
      config = JSON.parse(await readFile(configPath, "utf8"));
    } catch (error) {
      record("registration", "FAIL", `could not read ${configPath}: ${errorMessage(error)}`);
      return finish(undefined);
    }
    const registration = assessMcpConfig(config, { execPath: process.execPath, cliPath: cli });
    record("registration", registration.ok ? "PASS" : "FAIL", registration.detail);
    if (!registration.ok) return finish(undefined);

    const listed = runCapture(agy, ["mcp", "list"], { cwd: project, env, timeout: 60_000 });
    const listedResult = assessAgyMcpListRun(listed);
    record("agy mcp list", listedResult.ok ? "PASS" : "FAIL", `${listedResult.state}: ${listedResult.detail}`);

    const first = await readFile(configPath, "utf8");
    const second = runCapture(process.execPath, [cli, "install", "--host", "gemini"], {
      cwd: project,
      env,
      timeout: INSTALL_TIMEOUT_MS,
    });
    const repeated = await readFile(configPath, "utf8");
    if (second.status !== 0) {
      record("idempotency", "FAIL", `a second install failed: ${second.output || errorMessage(second.error)}`);
    } else if (repeated !== first) {
      record("idempotency", "FAIL", "a second install changed mcp_config.json");
    } else {
      record("idempotency", "PASS", "a second install left mcp_config.json byte-identical");
    }

    return finish({
      agyVersion: version,
      configPath,
      listed: listedResult.state,
      listedOk: listedResult.ok,
      idempotent: repeated === first,
    });
  } catch (error) {
    record("host proof", "FAIL", "unexpected error: " + errorMessage(error));
    return finish(undefined);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
