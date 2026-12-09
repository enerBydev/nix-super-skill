import { execFile } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_MAX_FILES_PER_REPOSITORY = 100;
const DEFAULT_MAX_BYTES_PER_FILE = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_NIXPKGS_CHANNEL = "nixos-unstable";
const DEFAULT_NIXPKGS_LIMIT = 1000;
const DEFAULT_NIXPKGS_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
const NIXPKGS_GIT_URL = "https://github.com/NixOS/nixpkgs";
const NIX_EXPERIMENTAL_FEATURES = ["--extra-experimental-features", "nix-command flakes"];

const TOKEN_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bnpm_[A-Za-z0-9]{20,}\b/g,
];

function positiveInteger(value, name, fallback) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function booleanFlag(value, name) {
  if (value === undefined || value === "") return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be "true" or "false"`);
}

function repositoryName(value, name) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`${name} must be a GitHub owner or repository name`);
  }
  return value;
}

function parseRepositories(raw) {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return [];
  if (typeof raw !== "string") {
    throw new Error("MINING_GITHUB_REPOSITORIES must be a JSON array of {owner, repo, paths[, ref]}");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("MINING_GITHUB_REPOSITORIES must be valid JSON");
  }
  if (!Array.isArray(parsed)) {
    throw new Error("MINING_GITHUB_REPOSITORIES must be a JSON array");
  }
  return parsed.map((entry, index) => {
    const prefix = `MINING_GITHUB_REPOSITORIES[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`${prefix} must be an object`);
    }
    const unknown = Object.keys(entry).filter((key) => !["owner", "repo", "ref", "paths"].includes(key));
    if (unknown.length > 0) throw new Error(`${prefix} has unknown keys: ${unknown.join(", ")}`);
    const owner = repositoryName(entry.owner, `${prefix}.owner`);
    const repo = repositoryName(entry.repo, `${prefix}.repo`);
    if (entry.ref !== undefined && (typeof entry.ref !== "string" || entry.ref.trim() === "")) {
      throw new Error(`${prefix}.ref must be a non-empty string when set`);
    }
    if (!Array.isArray(entry.paths) || entry.paths.length === 0
      || entry.paths.some((path) => typeof path !== "string" || path.trim() === "")) {
      throw new Error(`${prefix}.paths must be a non-empty array of strings`);
    }
    return {
      owner,
      repo,
      ...(entry.ref === undefined ? {} : { ref: entry.ref }),
      paths: [...entry.paths],
    };
  });
}

function nixpkgsChannel(value) {
  if (value === undefined || value === "") return DEFAULT_NIXPKGS_CHANNEL;
  const invalid = !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)
    || value.includes("..")
    || value.includes("//")
    || value.endsWith("/");
  if (invalid) throw new Error("MINING_NIXPKGS_CHANNEL must be a nixpkgs branch name such as nixos-unstable");
  return value;
}

function pinnedRevision(value) {
  if (value === undefined || value === "") return undefined;
  if (!/^[0-9a-f]{40}$/.test(value)) {
    throw new Error("MINING_NIXPKGS_REVISION must be a full 40-character lowercase commit SHA");
  }
  return value;
}

function searchQuery(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error('MINING_NIXPKGS_QUERY is required when MINING_NIXPKGS_ENABLED is "true" (for example "postgresql")');
  }
  if (value.includes("\0")) throw new Error("MINING_NIXPKGS_QUERY must not contain a NUL byte");
  if (value.startsWith("-")) throw new Error("MINING_NIXPKGS_QUERY must not start with '-'");
  return value;
}

export function miningConfigFromEnv(env = process.env) {
  const dataDir = env.NIX_SUPER_SKILL_DATA_DIR || join(env.HOME || homedir(), ".cache", "nix-super-skill");
  return {
    cacheDir: dataDir,
    repositories: parseRepositories(env.MINING_GITHUB_REPOSITORIES),
    githubToken: env.MINING_GITHUB_TOKEN || env.GITHUB_TOKEN || undefined,
    apiBaseUrl: env.MINING_GITHUB_API_BASE_URL || undefined,
    maxFilesPerRepository: positiveInteger(
      env.MINING_GITHUB_MAX_FILES_PER_REPOSITORY,
      "MINING_GITHUB_MAX_FILES_PER_REPOSITORY",
      DEFAULT_MAX_FILES_PER_REPOSITORY
    ),
    maxBytesPerFile: positiveInteger(
      env.MINING_GITHUB_MAX_BYTES_PER_FILE,
      "MINING_GITHUB_MAX_BYTES_PER_FILE",
      DEFAULT_MAX_BYTES_PER_FILE
    ),
    timeoutMs: positiveInteger(env.MINING_GITHUB_TIMEOUT_MS, "MINING_GITHUB_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
  };
}

/**
 * Nixpkgs mining is gated separately from GitHub mining so that a GitHub-only
 * run keeps working when MINING_NIXPKGS_ENABLED is unset.
 */
export function nixpkgsMiningConfigFromEnv(env = process.env) {
  if (!booleanFlag(env.MINING_NIXPKGS_ENABLED, "MINING_NIXPKGS_ENABLED")) return { enabled: false };
  return {
    enabled: true,
    channel: nixpkgsChannel(env.MINING_NIXPKGS_CHANNEL),
    revision: pinnedRevision(env.MINING_NIXPKGS_REVISION),
    query: searchQuery(env.MINING_NIXPKGS_QUERY),
    limit: positiveInteger(env.MINING_NIXPKGS_LIMIT, "MINING_NIXPKGS_LIMIT", DEFAULT_NIXPKGS_LIMIT),
    timeoutMs: positiveInteger(env.MINING_NIXPKGS_TIMEOUT_MS, "MINING_NIXPKGS_TIMEOUT_MS", DEFAULT_NIXPKGS_TIMEOUT_MS),
  };
}

function runCommand(binary, args, options = {}) {
  const env = { ...process.env, ...(options.env ?? {}) };
  const timeoutMs = options.timeoutMs;
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        encoding: "utf8",
        env,
        timeout: timeoutMs,
        maxBuffer: options.maxBuffer ?? DEFAULT_MAX_OUTPUT_BYTES,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr });
          return;
        }
        if (error.killed || error.signal) {
          reject(new Error(`${binary} timed out after ${timeoutMs}ms`));
          return;
        }
        const detail = String(stderr ?? "").trim().split("\n").slice(-5).join("\n");
        reject(new Error(`${binary} ${args.join(" ")} failed: ${detail || error.message}`));
      }
    );
  });
}

/**
 * Resolve the mutable channel branch to an immutable commit SHA exactly once.
 * The SHA, never the branch name, is what the search and the document
 * provenance use.
 */
export async function acquireNixpkgsRevision(config, options = {}) {
  const run = options.run ?? runCommand;
  const env = options.env ?? process.env;
  if (config.revision) return { revision: config.revision, source: "MINING_NIXPKGS_REVISION" };

  const failures = [];
  const gitRef = `refs/heads/${config.channel}`;
  try {
    const { stdout } = await run("git", ["ls-remote", NIXPKGS_GIT_URL, gitRef], { env, timeoutMs: config.timeoutMs });
    const match = String(stdout).match(/^([0-9a-f]{40})\t/m);
    if (!match) throw new Error(`git ls-remote returned no commit for ${gitRef}`);
    return { revision: match[1], source: `git ls-remote ${NIXPKGS_GIT_URL} ${gitRef}` };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }

  const channelRef = `github:NixOS/nixpkgs/${config.channel}`;
  try {
    const { stdout } = await run(
      "nix",
      [...NIX_EXPERIMENTAL_FEATURES, "flake", "metadata", "--json", channelRef],
      { env, timeoutMs: config.timeoutMs }
    );
    const metadata = JSON.parse(String(stdout));
    const revision = metadata?.locked?.rev ?? metadata?.revision;
    if (typeof revision !== "string" || !/^[0-9a-f]{40}$/.test(revision)) {
      throw new Error(`nix flake metadata for ${channelRef} did not report a full revision`);
    }
    return { revision, source: `nix flake metadata ${channelRef}` };
  } catch (error) {
    failures.push(error instanceof Error ? error.message : String(error));
  }

  throw new Error(`Unable to resolve an immutable nixpkgs revision for ${config.channel}: ${failures.join("; ")}`);
}

/**
 * Bounded `nix search --json` over the immutable flake ref. Empty output is a
 * failure, never an empty-but-successful dataset: the miner would otherwise
 * tombstone every previously mined package.
 */
export function createNixpkgsSearch(config, options = {}) {
  const run = options.run ?? runCommand;
  const env = options.env ?? process.env;
  const flakeRef = `github:NixOS/nixpkgs/${config.revision}`;
  return async () => {
    const args = [...NIX_EXPERIMENTAL_FEATURES, "search", "--json", flakeRef];
    if (config.query) args.push(config.query);
    try {
      const { stdout } = await run("nix", args, { env, timeoutMs: config.timeoutMs });
      let data;
      try {
        data = JSON.parse(String(stdout));
      } catch {
        return { success: false, error: `nix search returned invalid JSON for ${flakeRef}` };
      }
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length === 0) {
        return {
          success: false,
          error: `nix search returned no packages for ${flakeRef}${config.query ? ` matching "${config.query}"` : ""}`,
        };
      }
      return { success: true, data };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}

export function redactSecrets(text, secrets = []) {
  let redacted = String(text);
  for (const secret of secrets) {
    if (typeof secret === "string" && secret.length >= 4) redacted = redacted.split(secret).join("<redacted>");
  }
  for (const pattern of TOKEN_PATTERNS) redacted = redacted.replace(pattern, "<redacted>");
  return redacted;
}

function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

export function summarizeMiningResults(results) {
  const sources = (Array.isArray(results) ? results : []).map((result) => ({
    source: typeof result.source === "string" ? result.source : "(unknown source)",
    success: result.success === true,
    partial: result.partial === true,
    indexed: count(result.documentsIndexed),
    unchanged: count(result.documentsUnchanged),
    removed: count(result.documentsRemoved),
    skipped: count(result.skipped),
    errors: Array.isArray(result.errors) ? result.errors.map(String) : [],
    tookMs: count(result.tookMs),
  }));

  const failures = [];
  if (sources.length === 0) failures.push("no sources were mined");
  for (const source of sources) {
    if (!source.success) failures.push(`${source.source}: mining did not succeed`);
    if (source.partial) failures.push(`${source.source}: partial result (incomplete enumeration)`);
    if (source.errors.length > 0) failures.push(`${source.source}: ${source.errors.length} error(s)`);
    if (source.indexed + source.unchanged === 0) failures.push(`${source.source}: no documents indexed or retained`);
  }

  return {
    sources,
    indexed: sources.reduce((total, source) => total + source.indexed, 0),
    unchanged: sources.reduce((total, source) => total + source.unchanged, 0),
    removed: sources.reduce((total, source) => total + source.removed, 0),
    skipped: sources.reduce((total, source) => total + source.skipped, 0),
    ok: failures.length === 0,
    failures,
  };
}

export function formatMiningEvidence(evidence, secrets = []) {
  const details = Array.isArray(evidence.details) ? evidence.details : [];
  const lines = [
    "### Scheduled source mining",
    "",
    `- Result: **${evidence.ok ? "passed" : "failed"}**`,
    `- Sources: ${evidence.sources.length}`,
    ...details.map((detail) => `- ${redactSecrets(String(detail), secrets)}`),
    `- Documents indexed: ${evidence.indexed}`,
    `- Documents unchanged: ${evidence.unchanged}`,
    `- Documents removed: ${evidence.removed}`,
    `- Files skipped: ${evidence.skipped}`,
    "",
    "| Source | Success | Partial | Indexed | Unchanged | Removed | Skipped | Errors | Took (ms) |",
    "|---|---|---|---|---|---|---|---|---|",
    ...evidence.sources.map((source) =>
      `| ${redactSecrets(source.source, secrets)} | ${source.success} | ${source.partial} | ${source.indexed} | ${source.unchanged} | ${source.removed} | ${source.skipped} | ${source.errors.length} | ${source.tookMs} |`),
  ];

  if (evidence.failures.length > 0) {
    lines.push("", "Failures:", ...evidence.failures.map((failure) => `- ${redactSecrets(failure, secrets)}`));
  }
  const errors = evidence.sources.flatMap((source) => source.errors.map((error) => `${source.source}: ${error}`));
  if (errors.length > 0) {
    lines.push("", "Errors:", ...errors.map((error) => `- ${redactSecrets(error, secrets)}`));
  }
  return lines;
}

async function createDefaultMiner(config) {
  const { GitHubSourceMiner } = await import("../dist/mining/github-source.js");
  return new GitHubSourceMiner(config);
}

async function createDefaultNixpkgsMiner(config) {
  const { NixpkgsSourceMiner } = await import("../dist/mining/nixpkgs-source.js");
  return new NixpkgsSourceMiner({
    channel: config.channel,
    revision: config.revision,
    cacheDir: config.cacheDir,
    search: config.search,
    maxPackages: config.limit,
  });
}

function nixpkgsResultToSummary(result) {
  return {
    source: typeof result.source === "string" ? result.source : "nixpkgs",
    success: result.success === true,
    partial: result.partial === true,
    documentsIndexed: count(result.packagesIndexed),
    documentsUnchanged: count(result.packagesUnchanged),
    documentsRemoved: count(result.packagesRemoved),
    skipped: count(result.skipped),
    errors: Array.isArray(result.errors) ? result.errors.map(String) : [],
    tookMs: count(result.tookMs),
  };
}

function failedResult(source, error) {
  return {
    source,
    success: false,
    partial: false,
    documentsIndexed: 0,
    documentsUnchanged: 0,
    documentsRemoved: 0,
    skipped: 0,
    errors: [error instanceof Error ? error.message : String(error)],
    tookMs: 0,
  };
}

export async function runScheduledMining(options = {}) {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line) => console.log(line));
  const summaryPath = options.summaryPath ?? env.GITHUB_STEP_SUMMARY;
  const config = miningConfigFromEnv(env);
  const nixpkgs = nixpkgsMiningConfigFromEnv(env);
  const secrets = [config.githubToken].filter(Boolean);
  const details = [];
  const results = [];

  // Each source is optional on its own, but a run with no source at all is a
  // configuration error rather than a silent no-op.
  if (config.repositories.length === 0 && !nixpkgs.enabled) {
    throw new Error(
      "No mining sources are enabled: set MINING_GITHUB_REPOSITORIES or MINING_NIXPKGS_ENABLED=true"
    );
  }

  if (config.repositories.length === 0) {
    log("GitHub mining: skipped (MINING_GITHUB_REPOSITORIES is not set)");
  } else {
    log(`Mining GitHub sources: ${config.repositories.map((repository) => `${repository.owner}/${repository.repo} (${repository.paths.length} path(s))`).join(", ")}`);
    log(`Limits: maxFilesPerRepository=${config.maxFilesPerRepository}, maxBytesPerFile=${config.maxBytesPerFile}, timeoutMs=${config.timeoutMs}`);
    log(`Authentication: ${config.githubToken ? "token" : "anonymous"}`);

    try {
      const miner = options.createMiner ? options.createMiner(config) : await createDefaultMiner(config);
      results.push(...(await miner.syncAll()));
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error), secrets);
      const lines = ["### Scheduled source mining", "", "- Result: **failed**", `- Error: ${message}`];
      for (const line of lines) log(line);
      if (summaryPath) await appendFile(summaryPath, `${lines.join("\n")}\n`);
      throw new Error(`Scheduled source mining failed: ${message}`);
    }
  }

  if (!nixpkgs.enabled) {
    log("Nixpkgs mining: skipped (MINING_NIXPKGS_ENABLED is not 'true')");
  } else {
    log(`Mining nixpkgs channel ${nixpkgs.channel}: query=${nixpkgs.query || "(all packages)"}, limit=${nixpkgs.limit}, timeoutMs=${nixpkgs.timeoutMs}`);
    let revision;
    try {
      const acquire = options.acquireNixpkgsRevision ?? acquireNixpkgsRevision;
      const resolved = await acquire(nixpkgs, { env, log });
      revision = resolved.revision;
      details.push(`Nixpkgs revision: ${revision} (${resolved.source})`);
      log(`Nixpkgs revision: ${revision} (${resolved.source})`);
    } catch (error) {
      results.push(failedResult(`nixpkgs:${nixpkgs.channel}`, error));
    }

    if (revision) {
      try {
        const search = createNixpkgsSearch({ ...nixpkgs, revision }, { env });
        const minerConfig = { ...nixpkgs, revision, search, cacheDir: config.cacheDir };
        const miner = options.createNixpkgsMiner
          ? options.createNixpkgsMiner(minerConfig)
          : await createDefaultNixpkgsMiner(minerConfig);
        results.push(...(await miner.syncAll()).map(nixpkgsResultToSummary));
      } catch (error) {
        results.push(failedResult(`nixpkgs:${nixpkgs.channel}`, error));
      }
    }
  }

  const evidence = { ...summarizeMiningResults(results), details };
  const lines = formatMiningEvidence(evidence, secrets);
  for (const line of lines) log(line);
  if (summaryPath) await appendFile(summaryPath, `${lines.join("\n")}\n`);
  if (!evidence.ok) throw new Error(`Scheduled source mining failed: ${evidence.failures.join("; ")}`);
  return evidence;
}

const directRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (directRun) {
  try {
    await runScheduledMining();
  } catch (error) {
    const secrets = [process.env.MINING_GITHUB_TOKEN, process.env.GITHUB_TOKEN].filter(Boolean);
    console.error(`::error::${redactSecrets(error instanceof Error ? error.message : String(error), secrets)}`);
    process.exitCode = 1;
  }
}
