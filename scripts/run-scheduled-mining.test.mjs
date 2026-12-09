import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  formatMiningEvidence,
  miningConfigFromEnv,
  redactSecrets,
  runScheduledMining,
  summarizeMiningResults,
} from "./run-scheduled-mining.mjs";

function env(overrides = {}) {
  return {
    MINING_GITHUB_REPOSITORIES: JSON.stringify([{ owner: "NixOS", repo: "nixpkgs", paths: ["README.md"] }]),
    ...overrides,
  };
}

function result(overrides = {}) {
  return {
    source: "github:NixOS/nixpkgs",
    success: true,
    partial: false,
    documentsIndexed: 1,
    documentsUnchanged: 0,
    documentsRemoved: 0,
    skipped: 0,
    errors: [],
    tookMs: 5,
    ...overrides,
  };
}

test("parses repository configuration and applies bounded defaults", () => {
  const config = miningConfigFromEnv(env());
  assert.deepEqual(config.repositories, [{ owner: "NixOS", repo: "nixpkgs", paths: ["README.md"] }]);
  assert.equal(config.maxFilesPerRepository, 100);
  assert.equal(config.maxBytesPerFile, 256 * 1024);
  assert.equal(config.timeoutMs, 30_000);
  assert.equal(config.githubToken, undefined);
});

test("reads limits, token, and data directory from the environment", () => {
  const config = miningConfigFromEnv(env({
    MINING_GITHUB_MAX_FILES_PER_REPOSITORY: "7",
    MINING_GITHUB_MAX_BYTES_PER_FILE: "1024",
    MINING_GITHUB_TIMEOUT_MS: "5000",
    MINING_GITHUB_TOKEN: "token-value",
    NIX_SUPER_SKILL_DATA_DIR: "/tmp/mining-data",
  }));
  assert.equal(config.maxFilesPerRepository, 7);
  assert.equal(config.maxBytesPerFile, 1024);
  assert.equal(config.timeoutMs, 5000);
  assert.equal(config.githubToken, "token-value");
  assert.equal(config.cacheDir, "/tmp/mining-data");
});

test("rejects missing, malformed, or unsafe repository configuration", () => {
  assert.throws(() => miningConfigFromEnv({}), /MINING_GITHUB_REPOSITORIES is required/);
  assert.throws(() => miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: "{}" }), /non-empty JSON array/);
  assert.throws(() => miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: "not-json" }), /valid JSON/);
  assert.throws(
    () => miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: JSON.stringify([{ owner: "../o", repo: "r", paths: ["a.md"] }]) }),
    /owner/
  );
  assert.throws(
    () => miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: JSON.stringify([{ owner: "o", repo: "r", paths: [] }]) }),
    /paths/
  );
  assert.throws(
    () => miningConfigFromEnv(env({ MINING_GITHUB_MAX_FILES_PER_REPOSITORY: "0" })),
    /positive integer/
  );
});

test("accepts a run that only retained unchanged documents as nonempty evidence", () => {
  const evidence = summarizeMiningResults([result({ documentsIndexed: 0, documentsUnchanged: 3 })]);
  assert.equal(evidence.ok, true);
  assert.equal(evidence.indexed, 0);
  assert.equal(evidence.unchanged, 3);
});

test("surfaces failed, partial, error, and empty mining results", () => {
  assert.equal(summarizeMiningResults([]).ok, false);
  assert.equal(summarizeMiningResults([result({ success: false })]).ok, false);
  assert.equal(summarizeMiningResults([result({ partial: true })]).ok, false);
  assert.equal(summarizeMiningResults([result({ errors: ["boom"] })]).ok, false);
  assert.equal(summarizeMiningResults([result({ documentsIndexed: 0 })]).ok, false);

  const evidence = summarizeMiningResults([
    result({ source: "github:a/b", partial: true, documentsIndexed: 1 }),
    result({ source: "github:c/d", success: false, documentsIndexed: 0 }),
  ]);
  assert.equal(evidence.ok, false);
  assert.ok(evidence.failures.some((failure) => failure.includes("github:a/b: partial")));
  assert.ok(evidence.failures.some((failure) => failure.includes("github:c/d: mining did not succeed")));
});

test("redacts configured secrets and token shapes from evidence", () => {
  const secret = "super-secret-token-value";
  const evidence = summarizeMiningResults([result({
    source: `github:o/r?token=${secret}`,
    errors: [`request failed with ${secret} and ghp_abcdefghijklmnopqrstuvwxyz0123456789`],
  })]);
  const text = formatMiningEvidence(evidence, [secret]).join("\n");
  assert.ok(!text.includes(secret));
  assert.ok(!text.includes("ghp_abcdefghijklmnopqrstuvwxyz0123456789"));
  assert.ok(text.includes("<redacted>"));
  assert.equal(redactSecrets("nothing to hide", [secret]), "nothing to hide");
});

test("runs a bounded mining pass and writes a secret-free step summary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mining-summary-"));
  try {
    const summaryPath = join(dir, "summary.md");
    const logs = [];
    const secret = "token-that-must-not-appear";
    const evidence = await runScheduledMining({
      env: env({ MINING_GITHUB_TOKEN: secret, GITHUB_STEP_SUMMARY: summaryPath }),
      createMiner: () => ({
        syncAll: async () => [result({ documentsIndexed: 2, documentsUnchanged: 4 })],
      }),
      log: (line) => logs.push(line),
    });

    assert.equal(evidence.ok, true);
    assert.equal(evidence.indexed, 2);
    assert.equal(evidence.unchanged, 4);
    const summary = await readFile(summaryPath, "utf8");
    assert.match(summary, /Scheduled source mining/);
    assert.match(summary, /Documents indexed: 2/);
    assert.ok(!summary.includes(secret));
    assert.ok(logs.every((line) => !line.includes(secret)));
    assert.ok(logs.includes("Authentication: token"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects a partial mining pass and still records the evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mining-partial-"));
  try {
    const summaryPath = join(dir, "summary.md");
    await assert.rejects(
      runScheduledMining({
        env: env({ GITHUB_STEP_SUMMARY: summaryPath }),
        createMiner: () => ({
          syncAll: async () => [result({ partial: true, documentsIndexed: 1 })],
        }),
        log: () => {},
      }),
      /partial result/
    );
    const summary = await readFile(summaryPath, "utf8");
    assert.match(summary, /Result: \*\*failed\*\*/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rejects a miner that throws without leaking the configured token", async () => {
  const secret = "throwing-secret-token";
  await assert.rejects(
    runScheduledMining({
      env: env({ MINING_GITHUB_TOKEN: secret }),
      createMiner: () => ({
        syncAll: async () => {
          throw new Error(`request failed for ${secret}`);
        },
      }),
      log: () => {},
      summaryPath: "",
    }),
    (error) => {
      assert.ok(!error.message.includes(secret));
      assert.match(error.message, /<redacted>/);
      return true;
    }
  );
});
