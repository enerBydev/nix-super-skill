import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_MAX_FILES_PER_REPOSITORY = 100;
const DEFAULT_MAX_BYTES_PER_FILE = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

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

function repositoryName(value, name) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`${name} must be a GitHub owner or repository name`);
  }
  return value;
}

function parseRepositories(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error("MINING_GITHUB_REPOSITORIES is required (JSON array of {owner, repo, paths[, ref]})");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("MINING_GITHUB_REPOSITORIES must be valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("MINING_GITHUB_REPOSITORIES must be a non-empty JSON array");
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
  const lines = [
    "### Scheduled source mining",
    "",
    `- Result: **${evidence.ok ? "passed" : "failed"}**`,
    `- Sources: ${evidence.sources.length}`,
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

export async function runScheduledMining(options = {}) {
  const env = options.env ?? process.env;
  const log = options.log ?? ((line) => console.log(line));
  const summaryPath = options.summaryPath ?? env.GITHUB_STEP_SUMMARY;
  const config = miningConfigFromEnv(env);
  const secrets = [config.githubToken].filter(Boolean);

  log(`Mining GitHub sources: ${config.repositories.map((repository) => `${repository.owner}/${repository.repo} (${repository.paths.length} path(s))`).join(", ")}`);
  log(`Limits: maxFilesPerRepository=${config.maxFilesPerRepository}, maxBytesPerFile=${config.maxBytesPerFile}, timeoutMs=${config.timeoutMs}`);
  log(`Authentication: ${config.githubToken ? "token" : "anonymous"}`);

  let results;
  try {
    const miner = options.createMiner ? options.createMiner(config) : await createDefaultMiner(config);
    results = await miner.syncAll();
  } catch (error) {
    const message = redactSecrets(error instanceof Error ? error.message : String(error), secrets);
    const lines = ["### Scheduled source mining", "", "- Result: **failed**", `- Error: ${message}`];
    for (const line of lines) log(line);
    if (summaryPath) await appendFile(summaryPath, `${lines.join("\n")}\n`);
    throw new Error(`Scheduled source mining failed: ${message}`);
  }

  const evidence = summarizeMiningResults(results);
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
