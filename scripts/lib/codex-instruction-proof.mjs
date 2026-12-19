// Shared implementation of the deterministic Codex instruction-loading proof.
//
// The same code powers two entry points, so the guarantees cannot drift:
// - scripts/check-codex-instructions.mjs (standalone, prints PASS/FAIL/SKIP)
// - scripts/check-host-matrix.mjs (the npm run check:hosts matrix)
//
// `codex debug prompt-input` renders the model-visible prompt input list as
// JSON, offline and without credentials or a model call. The proof installs the
// built skill for Codex into an isolated HOME + CODEX_HOME (the real ~/.codex is
// never touched), writes a project-level AGENTS.md sentinel, renders the prompt
// input, and asserts:
// - the managed AGENTS.md block text appears,
// - the project sentinel appears (Codex loads AGENTS.md hierarchically),
// - a control sentinel that was never written does not appear.
//
// This proves INSTRUCTION LOADING only. It does not prove that the model
// follows the instruction or calls a tool.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const SKILL_ID = "nix-super-skill";
// The block marker is a stable substring of the managed AGENTS.md directive
// (toolFirstDirective); the sentinels are unique strings the proof controls.
export const BLOCK_MARKER = "call a Nix tool before running the nix CLI";
export const PROJECT_SENTINEL = "NSS-PROJECT-AGENTS-SENTINEL-200";
export const CONTROL_SENTINEL = "NSS-CONTROL-SENTINEL-NEVER-WRITTEN-200";
export const INSTALL_TIMEOUT_MS = 120_000;
export const PROMPT_INPUT_TIMEOUT_MS = 60_000;
// Bounded runtime: worst case for one run is install 120 s + one prompt-input
// render 60 s = 180 s, plus a bounded teardown. Every command has a timeout.

const defaultRoot = resolve(import.meta.dirname, "..", "..");

export function commandExists(command, env = process.env) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 10_000, env });
  return !(result.error?.code === "ENOENT");
}

export function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Drop host/agent overrides from the developer's shell so the proof only sees
 * the configuration it installs itself (CI has none, a laptop may).
 */
export function isolatedEnv({ home, codexHome }) {
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited)) {
    if (key.startsWith("CODEX_") || key.startsWith("OPENAI_") || key.startsWith("NIX_SUPER_SKILL_")) {
      delete inherited[key];
    }
  }
  return { ...inherited, HOME: home, CODEX_HOME: codexHome };
}

/**
 * Parse `codex debug prompt-input` stdout. The real output is one JSON array
 * of message entries whose content is an array of
 * `{ type: "input_text", text }`, but Codex may print warnings around it, so
 * fall back to the bracketed span.
 */
export function parsePromptInput(output) {
  const text = typeof output === "string" ? output.trim() : "";
  if (text.length === 0) throw new Error("codex debug prompt-input produced no output");
  const candidates = [text];
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start >= 0 && end > start) candidates.push(text.slice(start, end + 1));
  let lastError;
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error("codex debug prompt-input output is not JSON: " + errorMessage(lastError));
}

/**
 * The model-visible text of the prompt input entries: message content (a
 * string or an array of text parts) and any text part. Metadata, ids and tool
 * schemas are not instructions and are ignored.
 */
export function promptInputText(entries) {
  const parts = [];
  const visit = (entry) => {
    if (typeof entry === "string") {
      parts.push(entry);
      return;
    }
    if (Array.isArray(entry)) {
      for (const item of entry) visit(item);
      return;
    }
    if (entry === null || typeof entry !== "object") return;
    if (typeof entry.text === "string") {
      parts.push(entry.text);
      return;
    }
    const content = entry.content;
    if (typeof content === "string") parts.push(content);
    else if (content !== undefined) visit(content);
  };
  visit(entries);
  return parts.join("\n");
}

/**
 * Decide whether Codex rendered the managed block and the project sentinel,
 * without the control sentinel. Accepts the parsed entries or the raw text.
 */
export function evaluateCodexPromptInput(input, {
  blockMarker = BLOCK_MARKER,
  projectSentinel = PROJECT_SENTINEL,
  controlSentinel = CONTROL_SENTINEL,
} = {}) {
  const text = typeof input === "string" ? input : promptInputText(input);
  const blockPresent = text.includes(blockMarker);
  const projectSentinelPresent = text.includes(projectSentinel);
  const controlSentinelPresent = text.includes(controlSentinel);
  return {
    ok: blockPresent && projectSentinelPresent && !controlSentinelPresent,
    blockPresent,
    projectSentinelPresent,
    controlSentinelPresent,
    textLength: text.length,
  };
}

/**
 * Run the whole proof. The report callback receives
 * (host, layer, status, detail) exactly like the host matrix reporter.
 * Returns { status, passes, failures, skips, checks, evidence }.
 */
export async function runCodexInstructionProof(options = {}) {
  const {
    root = defaultRoot,
    cli = join(root, "dist", "cli.js"),
    report = () => {},
    codex = "codex",
    // Strict mode is for CI, where a preceding step guarantees the build and
    // the CLI: a missing prerequisite is then a broken pipeline, not a skip.
    strict = false,
    installTimeoutMs = INSTALL_TIMEOUT_MS,
    promptInputTimeoutMs = PROMPT_INPUT_TIMEOUT_MS,
  } = options;
  const host = "Codex";
  const checks = [];
  const record = (layer, status, detail) => {
    checks.push({ host, layer, status, detail });
    report(host, layer, status, detail);
  };
  const finish = (evidence) => {
    const count = (status) => checks.filter((check) => check.status === status).length;
    const passes = count("PASS");
    const failures = count("FAIL");
    const skips = count("SKIP");
    const status = failures > 0 ? "FAIL" : skips > 0 && passes === 0 ? "SKIP" : "PASS";
    return { status, passes, failures, skips, checks, evidence };
  };

  const base = await mkdtemp(join(tmpdir(), "nix-super-skill-codex-"));
  const home = join(base, "home");
  const codexHome = join(home, ".codex");
  const project = join(base, "project");
  const env = isolatedEnv({ home, codexHome });
  try {
    await mkdir(home, { recursive: true });
    await mkdir(project, { recursive: true });

    // The version probe runs in the isolated environment too. Codex churns an
    // ephemeral helper lock under $CODEX_HOME/tmp on every invocation, and the
    // real ~/.codex must stay untouched even for that probe.
    if (!commandExists(codex, env)) {
      record("instructions", strict ? "FAIL" : "SKIP", codex + " CLI not installed; install Codex to run this proof");
      return finish(undefined);
    }
    if (!existsSync(cli)) {
      record("instructions", strict ? "FAIL" : "SKIP", "missing " + cli + "; run npm run build first");
      return finish(undefined);
    }

    const install = spawnSync(process.execPath, [cli, "install", "--host", "codex"], {
      cwd: project,
      env,
      encoding: "utf8",
      timeout: installTimeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (install.status !== 0) {
      const reason = install.error
        ? errorMessage(install.error)
        : `${install.stdout ?? ""}${install.stderr ?? ""}`.trim().slice(0, 400);
      record("install", "FAIL", "nix-super-skill install --host codex failed: " + reason);
      return finish(undefined);
    }

    const agentsPath = join(codexHome, "AGENTS.md");
    let agentsBlock;
    try {
      agentsBlock = await readFile(agentsPath, "utf8");
    } catch (error) {
      record("install", "FAIL", "could not read " + agentsPath + ": " + errorMessage(error));
      return finish(undefined);
    }
    if (!agentsBlock.includes(BLOCK_MARKER)) {
      record("install", "FAIL", "the managed block is missing from " + agentsPath);
      return finish(undefined);
    }
    record("install", "PASS", "nix-super-skill install --host codex (global) wrote the managed block to " + agentsPath);

    const projectAgents = join(project, "AGENTS.md");
    await writeFile(projectAgents, "# Project instructions\n\n" + PROJECT_SENTINEL + "\n");

    const rendered = spawnSync(codex, ["debug", "prompt-input", "hello"], {
      cwd: project,
      env,
      encoding: "utf8",
      timeout: promptInputTimeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (rendered.status !== 0) {
      const reason = rendered.error
        ? errorMessage(rendered.error)
        : `${rendered.stdout ?? ""}${rendered.stderr ?? ""}`.trim().slice(0, 400);
      record("prompt input", "FAIL", `codex debug prompt-input did not complete (status ${rendered.status}): ` + reason);
      return finish(undefined);
    }
    let entries;
    try {
      entries = parsePromptInput(rendered.stdout);
    } catch (error) {
      record("prompt input", "FAIL", errorMessage(error));
      return finish(undefined);
    }
    record(
      "prompt input",
      "PASS",
      `codex debug prompt-input rendered ${Array.isArray(entries) ? entries.length : "?"} entries as JSON (${(rendered.stdout ?? "").length} chars)`
    );

    const verdict = evaluateCodexPromptInput(entries);
    record(
      "instructions",
      verdict.blockPresent ? "PASS" : "FAIL",
      verdict.blockPresent
        ? 'the managed AGENTS.md block text is model-visible: "' + BLOCK_MARKER + '"'
        : "the managed AGENTS.md block text is absent from the rendered prompt input"
    );
    record(
      "instructions",
      verdict.projectSentinelPresent ? "PASS" : "FAIL",
      verdict.projectSentinelPresent
        ? "the project-level AGENTS.md sentinel is model-visible (" + PROJECT_SENTINEL + "): hierarchical loading works"
        : "the project-level AGENTS.md sentinel is absent from the rendered prompt input"
    );
    record(
      "instructions",
      verdict.controlSentinelPresent ? "FAIL" : "PASS",
      verdict.controlSentinelPresent
        ? "the control sentinel (" + CONTROL_SENTINEL + ") was never written but is model-visible"
        : "the control sentinel (" + CONTROL_SENTINEL + ") was never written and is absent"
    );
    record("limit", "INFO", "this proves INSTRUCTION LOADING only - not that the model follows the instruction or calls a tool");

    return finish({
      agentsPath,
      projectAgents,
      blockMarker: BLOCK_MARKER,
      blockPresent: verdict.blockPresent,
      projectSentinelPresent: verdict.projectSentinelPresent,
      controlSentinelPresent: verdict.controlSentinelPresent,
      textLength: verdict.textLength,
    });
  } catch (error) {
    record("instructions", "FAIL", "unexpected error: " + errorMessage(error));
    return finish(undefined);
  } finally {
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
