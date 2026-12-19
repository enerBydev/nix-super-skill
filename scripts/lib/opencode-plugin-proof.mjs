// Shared implementation of the deterministic OpenCode activation proof.
//
// The same code powers three entry points, so the guarantees cannot drift:
// - scripts/check-opencode-plugin.mjs (standalone, prints PASS/FAIL/SKIP)
// - scripts/check-host-matrix.mjs (the npm run check:hosts matrix)
// - tests/integration/opencode-plugin-host.integration.test.ts (vitest)
//
// Everything here is deterministic and makes no LLM call: prompts are
// enqueued with resume:false, so the plugin's prompt hook runs but no agent
// turn (and no model request) starts.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SKILL_ID = "nix-super-skill";
export const NIX_PROMPT = "nix build .#hello";
export const CONTROL_PROMPT = "write me a haiku about penguins";
// Budgets are sized for a cold GitHub runner: generous enough not to flake
// on slow module loading, but every wait is bounded (see the worst-case
// arithmetic in docs/public/host-support.md).
export const SERVER_START_TIMEOUT_MS = 120_000;
// Since #184 the MCP server answers initialize before building the skill
// context, so connecting is module loading only: ~1-3 s on the loaded
// development host (4 cores; medians 2.3 s under load ~13 and 1.0 s later).
// 60 s keeps >15x headroom for a cold runner instead of the old 180 s.
export const MCP_CONNECT_TIMEOUT_MS = 60_000;
export const PROMPT_TIMEOUT_MS = 90_000;
export const SKILL_LIST_TIMEOUT_MS = 60_000;
export const API_REQUEST_TIMEOUT_MS = 30_000;
// OpenCode's default MCP startup budget is short enough that a slow machine can
// turn a working connection into "Request timed out". The proof raises the host
// budget in the throwaway project config; it does not change the installer, the
// plugin, or the MCP server. It matches MCP_CONNECT_TIMEOUT_MS for the same
// reason: the handshake no longer waits for the skill context (#184).
export const HOST_MCP_STARTUP_TIMEOUT_MS = 60_000;

const defaultRoot = resolve(import.meta.dirname, "..", "..");

export function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

/**
 * Parse the two startup lines of `opencode serve` from a byte stream.
 * Chunks can split a line anywhere, so only complete lines are parsed and a
 * truncated URL or password is never accepted.
 */
export function createServeOutputParser() {
  let pending = "";
  let url;
  let password;
  return {
    push(chunk) {
      pending += chunk.toString();
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        url ??= /http:\/\/[0-9.]+:[0-9]+/.exec(line)?.[0];
        password ??= /server password (\S+)\s*$/.exec(line)?.[1];
      }
      return this;
    },
    get url() {
      return url;
    },
    get password() {
      return password;
    },
    get ready() {
      return url !== undefined && password !== undefined;
    },
  };
}

/** The prompt payload of an enqueued message, across response wrappers. */
export function promptPayload(response) {
  return response?.data?.payload ?? response?.payload ?? response?.data ?? response ?? {};
}

export function attachedSkills(response) {
  const skills = promptPayload(response).skills;
  return Array.isArray(skills) ? skills : [];
}

export function skillID(entry) {
  if (typeof entry === "string") return entry;
  return typeof entry?.id === "string" ? entry.id : undefined;
}

/** The expanded skill text the host attached, when it attached more than an id. */
export function attachedSkillText(response, id = SKILL_ID) {
  const entry = attachedSkills(response).find((candidate) => skillID(candidate) === id);
  if (!entry || typeof entry === "string") return "";
  for (const key of ["text", "content", "body", "markdown"]) {
    if (typeof entry[key] === "string") return entry[key];
  }
  return "";
}

/**
 * Decide whether a Nix prompt got the full skill: the id must be attached and
 * the expanded text must contain a marker taken from the real SKILL.md body.
 */
export function evaluateNixPrompt(response, { id = SKILL_ID, bodyMarker } = {}) {
  const ids = attachedSkills(response).map(skillID).filter((entry) => entry !== undefined);
  const idAttached = ids.includes(id);
  const text = attachedSkillText(response, id);
  const bodyAttached = text.length > 0 && (bodyMarker === undefined || text.includes(bodyMarker));
  return { ok: idAttached && bodyAttached, idAttached, bodyAttached, ids, textLength: text.length };
}

/** Decide whether a clearly non-Nix prompt stayed free of the skill. */
export function evaluateControlPrompt(response, { id = SKILL_ID } = {}) {
  const ids = attachedSkills(response).map(skillID).filter((entry) => entry !== undefined);
  return { ok: !ids.includes(id), attached: ids.includes(id), ids };
}

export function mcpServerEntry(response, id = SKILL_ID) {
  const servers = Array.isArray(response?.data) ? response.data : [];
  return servers.find((entry) => entry?.name === id);
}

export function mcpServerStatus(response, id = SKILL_ID) {
  const status = mcpServerEntry(response, id)?.status;
  if (typeof status === "string") return status;
  return typeof status?.status === "string" ? status.status : undefined;
}

export function mcpServerConnected(response, id = SKILL_ID) {
  return mcpServerStatus(response, id) === "connected";
}

export function skillListEntries(response) {
  return Array.isArray(response?.data) ? response.data : [];
}

export function listedSkillIDs(response) {
  return skillListEntries(response)
    .map((entry) => entry?.id)
    .filter((id) => typeof id === "string");
}

export function listsSkill(response, id = SKILL_ID) {
  return listedSkillIDs(response).includes(id);
}

/**
 * Poll GET /api/mcp until the server reports the MCP server connected, bounded
 * by timeoutMs. The MCP server connects lazily after the HTTP server is up, so
 * an immediate assertion would race it.
 */
export async function pollMcpConnection(api, { id = SKILL_ID, timeoutMs = MCP_CONNECT_TIMEOUT_MS, intervalMs = 500 } = {}) {
  const started = Date.now();
  let lastStatus = "absent";
  for (;;) {
    const response = await api("GET", "/api/mcp");
    lastStatus = mcpServerStatus(response, id) ?? "absent";
    const elapsedMs = Date.now() - started;
    if (lastStatus === "connected") return { connected: true, lastStatus, elapsedMs, response };
    if (elapsedMs >= timeoutMs) return { connected: false, lastStatus, elapsedMs, response };
    await sleep(intervalMs);
  }
}

/** Poll GET /api/skill until the skill appears, bounded by timeoutMs. */
export async function pollSkillListed(api, { id = SKILL_ID, timeoutMs = SKILL_LIST_TIMEOUT_MS, intervalMs = 500 } = {}) {
  const started = Date.now();
  let lastIDs = [];
  for (;;) {
    const response = await api("GET", "/api/skill");
    lastIDs = listedSkillIDs(response);
    const elapsedMs = Date.now() - started;
    if (lastIDs.includes(id)) return { listed: true, lastIDs, elapsedMs, response };
    if (elapsedMs >= timeoutMs) return { listed: false, lastIDs, elapsedMs, response };
    await sleep(intervalMs);
  }
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/;

/**
 * Pick a substantial body line from SKILL.md to prove the attached text is the
 * real body and not just an id. Derived from the installed artifact, so it does
 * not go stale when the skill text is edited.
 */
export function skillBodyExcerpt(markdown) {
  if (typeof markdown !== "string") return undefined;
  const body = markdown.replace(FRONTMATTER, "");
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length < 20) continue;
    if (trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("|")) continue;
    if (trimmed.startsWith("- ")) continue;
    return trimmed;
  }
  return undefined;
}

export function commandExists(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 10_000 });
  return !(result.error?.code === "ENOENT");
}

export function isolatedEnv(base, home) {
  // Drop host/agent overrides from the developer's shell so the proof only sees
  // the configuration it installs itself (CI has none, a laptop may).
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited)) {
    if (key.startsWith("OPENCODE_") || key.startsWith("NIX_SUPER_SKILL_")) delete inherited[key];
  }
  return {
    ...inherited,
    HOME: home,
    XDG_CONFIG_HOME: join(base, "xdg-config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/** Stop the server and wait until the process has actually exited. */
export async function stopServer(child, { timeoutMs = 10_000 } = {}) {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise((resolveClose) => child.once("close", resolveClose));
  child.kill();
  let timer;
  const timedOut = await Promise.race([
    closed.then(() => false),
    new Promise((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout(true), timeoutMs);
    }),
  ]);
  clearTimeout(timer);
  if (timedOut && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await closed;
  }
}

/**
 * Start `opencode serve` on an ephemeral loopback port and resolve once both
 * the URL and the password were printed. The child is always stopped again on
 * failure, so a broken startup cannot leak a server process.
 */
export async function startServer({ command = "opencode", cwd, env, timeoutMs = SERVER_START_TIMEOUT_MS } = {}) {
  const child = spawn(command, ["serve", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parser = createServeOutputParser();
  let output = "";
  let spawnError;
  const capture = (chunk) => {
    output = (output + chunk.toString()).slice(-4000);
    parser.push(chunk);
  };
  child.stdout?.on("data", capture);
  child.stderr?.on("data", capture);
  child.once("error", (error) => {
    spawnError = error;
    output += "\n" + error.message;
  });
  try {
    const deadline = Date.now() + timeoutMs;
    while (!parser.ready && Date.now() < deadline) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) break;
      await sleep(50);
    }
    if (!parser.ready) throw new Error("opencode serve did not print a URL and password: " + output);
    return { url: parser.url, password: parser.password, child, output };
  } catch (error) {
    await stopServer(child);
    throw error;
  }
}

export function createApi(server) {
  const authorization = "Basic " + Buffer.from("opencode:" + server.password).toString("base64");
  return async function api(method, path, body) {
    const response = await fetch(server.url + path, {
      method,
      headers: {
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      // A hung host request must not hang the proof forever.
      signal: AbortSignal.timeout(API_REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(method + " " + path + " returned " + response.status + ": " + text.slice(0, 500));
    return text.length > 0 ? JSON.parse(text) : undefined;
  };
}

export async function promptFreshSession(api, text, title) {
  const created = await api("POST", "/api/session", { title });
  const sessionID = created?.data?.id;
  if (typeof sessionID !== "string") throw new Error("POST /api/session did not return a session id");
  // resume:false enqueues the prompt without starting an agent turn, so the
  // plugin's prompt hook runs with no model call.
  return api("POST", "/api/session/" + sessionID + "/prompt", { text, resume: false });
}

/**
 * Run the whole proof. The report callback receives
 * (host, layer, status, detail) exactly like the host matrix reporter.
 * Returns { status, passes, failures, skips, checks, evidence }.
 */
export async function runOpenCodePluginProof(options = {}) {
  const {
    root = defaultRoot,
    cli = join(root, "dist", "cli.js"),
    report = () => {},
    opencode = "opencode",
    // Strict mode is for CI, where a preceding step guarantees the build and
    // the CLI: a missing prerequisite is then a broken pipeline, not a skip.
    strict = false,
    serverStartTimeoutMs = SERVER_START_TIMEOUT_MS,
    mcpTimeoutMs = MCP_CONNECT_TIMEOUT_MS,
    promptTimeoutMs = PROMPT_TIMEOUT_MS,
    skillListTimeoutMs = SKILL_LIST_TIMEOUT_MS,
  } = options;
  const host = "OpenCode";
  const checks = [];
  const record = (layer, status, detail) => {
    checks.push({ host, layer, status, detail });
    report(host, layer, status, detail);
  };
  const finish = (evidence) => {
    const passes = checks.filter((check) => check.status === "PASS").length;
    const failures = checks.filter((check) => check.status === "FAIL").length;
    const skips = checks.filter((check) => check.status === "SKIP").length;
    const status = failures > 0 ? "FAIL" : skips > 0 && passes === 0 ? "SKIP" : "PASS";
    return { status, passes, failures, skips, checks, evidence };
  };

  if (!commandExists(opencode)) {
    record(
      "activation",
      strict ? "FAIL" : "SKIP",
      "opencode CLI not installed; install " + opencode + " to run this proof"
    );
    return finish(undefined);
  }
  if (!existsSync(cli)) {
    record("activation", strict ? "FAIL" : "SKIP", "missing " + cli + "; run npm run build first");
    return finish(undefined);
  }

  const base = await mkdtemp(join(tmpdir(), "nix-super-skill-opencode-"));
  const home = join(base, "home");
  const project = join(base, "project");
  const env = isolatedEnv(base, home);
  let server;
  try {
    await mkdir(home, { recursive: true });
    await mkdir(project, { recursive: true });

    try {
      execFileSync(process.execPath, [cli, "install"], {
        cwd: project,
        env,
        encoding: "utf8",
        timeout: serverStartTimeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
      });
      record("install", "PASS", "nix-super-skill install wrote the skill, MCP entry and activation plugin");
    } catch (error) {
      record("install", "FAIL", "nix-super-skill install failed: " + errorMessage(error));
      return finish(undefined);
    }

    const configRoot = join(env.XDG_CONFIG_HOME, "opencode");
    const pluginDir = join(configRoot, "plugins", SKILL_ID);
    const installedSkill = join(configRoot, "skills", SKILL_ID, "SKILL.md");
    if (existsSync(join(pluginDir, "index.js"))) {
      record("install", "PASS", "activation plugin entry exists at " + join(pluginDir, "index.js"));
    } else {
      record("install", "FAIL", "activation plugin entry missing at " + join(pluginDir, "index.js"));
    }
    if (existsSync(installedSkill)) {
      record("install", "PASS", "installed SKILL.md exists at " + installedSkill);
    } else {
      record("install", "FAIL", "installed SKILL.md missing at " + installedSkill);
    }
    if (existsSync(join(home, ".config", "opencode"))) {
      record("install", "FAIL", "installer wrote outside XDG_CONFIG_HOME into " + join(home, ".config", "opencode"));
    } else {
      record("install", "PASS", "installer honored XDG_CONFIG_HOME (nothing written to HOME/.config/opencode)");
    }

    const bodyMarker = existsSync(installedSkill) ? skillBodyExcerpt(await readFile(installedSkill, "utf8")) : undefined;
    if (bodyMarker === undefined) {
      record("install", "FAIL", "could not derive a body marker from " + installedSkill);
    }

    // Raise only the host's MCP startup budget for this throwaway project.
    await writeFile(
      join(project, "opencode.json"),
      JSON.stringify({ mcp: { timeout: { startup: HOST_MCP_STARTUP_TIMEOUT_MS, catalog: HOST_MCP_STARTUP_TIMEOUT_MS } } }, null, 2) + "\n"
    );

    try {
      server = await startServer({ command: opencode, cwd: project, env, timeoutMs: serverStartTimeoutMs });
      record("server", "PASS", "opencode serve started on " + server.url);
    } catch (error) {
      record("server", "FAIL", errorMessage(error));
      return finish(undefined);
    }
    const api = createApi(server);

    let nixVerdict;
    const nixDeadline = Date.now() + promptTimeoutMs;
    do {
      try {
        const nixResponse = await promptFreshSession(api, NIX_PROMPT, "nix-super-skill activation proof");
        nixVerdict = evaluateNixPrompt(nixResponse, { bodyMarker });
      } catch (error) {
        nixVerdict = { ok: false, idAttached: false, bodyAttached: false, ids: [], textLength: 0, error: errorMessage(error) };
      }
      if (nixVerdict.ok) break;
      await sleep(500);
    } while (Date.now() < nixDeadline);
    if (nixVerdict.ok) {
      record("activation", "PASS", "Nix prompt attached " + SKILL_ID + " with its expanded body (" + nixVerdict.textLength + " chars)");
    } else {
      record(
        "activation",
        "FAIL",
        "Nix prompt did not attach " + SKILL_ID + " with its body: id=" + String(nixVerdict.idAttached) + ", body=" + String(nixVerdict.bodyAttached) + (nixVerdict.error ? ", error=" + nixVerdict.error : "")
      );
    }

    let controlVerdict;
    try {
      const controlResponse = await promptFreshSession(api, CONTROL_PROMPT, "nix-super-skill control prompt");
      controlVerdict = evaluateControlPrompt(controlResponse);
    } catch (error) {
      controlVerdict = { ok: false, attached: false, ids: [], error: errorMessage(error) };
    }
    if (controlVerdict.ok) {
      record("activation", "PASS", "control prompt (\"" + CONTROL_PROMPT + "\") did not attach " + SKILL_ID);
    } else {
      record("activation", "FAIL", "control prompt attached " + SKILL_ID + " or failed: ids=" + JSON.stringify(controlVerdict.ids) + (controlVerdict.error ? ", error=" + controlVerdict.error : ""));
    }

    const mcp = await pollMcpConnection(api, { timeoutMs: mcpTimeoutMs }).catch((error) => ({
      connected: false,
      lastStatus: "request failed: " + errorMessage(error),
      elapsedMs: 0,
    }));
    if (mcp.connected) {
      record("MCP", "PASS", "GET /api/mcp reports " + SKILL_ID + " connected after " + mcp.elapsedMs + "ms");
    } else {
      record("MCP", "FAIL", "GET /api/mcp did not report " + SKILL_ID + " connected within " + mcpTimeoutMs + "ms (last status: " + mcp.lastStatus + ")");
    }

    const skillList = await pollSkillListed(api, { timeoutMs: skillListTimeoutMs }).catch((error) => ({
      listed: false,
      lastIDs: [],
      elapsedMs: 0,
      error: errorMessage(error),
    }));
    if (skillList.listed) {
      record("skill API", "PASS", "GET /api/skill lists " + SKILL_ID);
    } else {
      record("skill API", "FAIL", "GET /api/skill did not list " + SKILL_ID + " within " + skillListTimeoutMs + "ms (last ids: " + JSON.stringify(skillList.lastIDs) + (skillList.error ? ", error: " + skillList.error : "") + ")");
    }

    let logLoadedPlugin = false;
    try {
      const log = await readFile(join(env.XDG_DATA_HOME, "opencode", "log", "opencode.log"), "utf8");
      logLoadedPlugin = log.includes("loading plugin") && log.includes(pluginDir);
    } catch (error) {
      record("plugin log", "FAIL", "could not read the OpenCode log: " + errorMessage(error));
    }
    if (logLoadedPlugin) record("plugin log", "PASS", "OpenCode log contains \"loading plugin\" and " + pluginDir);
    else if (!checks.some((check) => check.layer === "plugin log")) record("plugin log", "FAIL", "OpenCode log does not show the plugin loading from " + pluginDir);

    return finish({
      pluginDir,
      installedSkill,
      bodyMarker,
      logLoadedPlugin,
      nixPrompt: { ids: nixVerdict.ids, textLength: nixVerdict.textLength, idAttached: nixVerdict.idAttached, bodyAttached: nixVerdict.bodyAttached },
      controlPrompt: { ids: controlVerdict.ids, attached: controlVerdict.attached },
      mcp: { connected: mcp.connected, lastStatus: mcp.lastStatus, elapsedMs: mcp.elapsedMs },
      skillList: { listed: skillList.listed, ids: skillList.lastIDs },
    });
  } catch (error) {
    record("proof", "FAIL", "unexpected error: " + errorMessage(error));
    return finish(undefined);
  } finally {
    if (server) await stopServer(server.child);
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
