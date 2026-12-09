import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach, beforeEach } from "node:test";
import {
  acquireNixpkgsRevision,
  createNixpkgsSearch,
  formatMiningEvidence,
  miningConfigFromEnv,
  nixpkgsMiningConfigFromEnv,
  redactSecrets,
  runScheduledMining,
  summarizeMiningResults,
} from "./run-scheduled-mining.mjs";

const SHA = "0123456789abcdef0123456789abcdef01234567";

let binDir;

beforeEach(async () => {
  binDir = await mkdtemp(join(tmpdir(), "mining-fake-bin-"));
});

afterEach(async () => {
  await rm(binDir, { recursive: true, force: true });
});

async function fakeBinary(name, script) {
  const file = join(binDir, name);
  await writeFile(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return file;
}

function pathEnv(overrides = {}) {
  return { PATH: `${binDir}:${process.env.PATH ?? ""}`, ...overrides };
}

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

function nixpkgsResult(overrides = {}) {
  return {
    source: "nixpkgs:nixos-unstable",
    success: true,
    partial: false,
    packagesIndexed: 2,
    packagesUnchanged: 0,
    packagesRemoved: 0,
    skipped: 0,
    errors: [],
    tookMs: 9,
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

test("treats GitHub repositories as optional so nixpkgs can mine alone", () => {
  assert.deepEqual(miningConfigFromEnv({}).repositories, []);
  assert.deepEqual(miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: "" }).repositories, []);
  assert.deepEqual(miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: "[]" }).repositories, []);
});

test("rejects malformed or unsafe repository configuration", () => {
  assert.throws(() => miningConfigFromEnv({ MINING_GITHUB_REPOSITORIES: "{}" }), /JSON array/);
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

function nixpkgsEnv(overrides = {}) {
  return { MINING_NIXPKGS_ENABLED: "true", MINING_NIXPKGS_QUERY: "postgresql", ...overrides };
}

test("parses nixpkgs mining only when its own gate is enabled", () => {
  assert.deepEqual(nixpkgsMiningConfigFromEnv({}), { enabled: false });
  assert.deepEqual(nixpkgsMiningConfigFromEnv({ MINING_NIXPKGS_ENABLED: "false" }), { enabled: false });

  const defaults = nixpkgsMiningConfigFromEnv(nixpkgsEnv());
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.channel, "nixos-unstable");
  assert.equal(defaults.revision, undefined);
  assert.equal(defaults.query, "postgresql");
  assert.equal(defaults.limit, 1000);
  assert.equal(defaults.timeoutMs, 15 * 60 * 1000);
  assert.throws(() => nixpkgsMiningConfigFromEnv({ MINING_NIXPKGS_ENABLED: "true" }), /MINING_NIXPKGS_QUERY is required/);
});

test("reads bounded nixpkgs settings from the environment", () => {
  const config = nixpkgsMiningConfigFromEnv({
    MINING_NIXPKGS_ENABLED: "true",
    MINING_NIXPKGS_CHANNEL: "nixpkgs-unstable",
    MINING_NIXPKGS_REVISION: SHA,
    MINING_NIXPKGS_QUERY: "postgresql",
    MINING_NIXPKGS_LIMIT: "25",
    MINING_NIXPKGS_TIMEOUT_MS: "5000",
  });
  assert.deepEqual(config, {
    enabled: true,
    channel: "nixpkgs-unstable",
    revision: SHA,
    query: "postgresql",
    limit: 25,
    timeoutMs: 5000,
  });
});

test("rejects unsafe or malformed nixpkgs settings", () => {
  assert.throws(() => nixpkgsMiningConfigFromEnv({ MINING_NIXPKGS_ENABLED: "yes" }), /"true" or "false"/);
  assert.throws(() => nixpkgsMiningConfigFromEnv(nixpkgsEnv({ MINING_NIXPKGS_CHANNEL: "../main" })), /CHANNEL/);
  assert.throws(() => nixpkgsMiningConfigFromEnv(nixpkgsEnv({ MINING_NIXPKGS_REVISION: "main" })), /40-character/);
  assert.throws(() => nixpkgsMiningConfigFromEnv(nixpkgsEnv({ MINING_NIXPKGS_QUERY: "-x" })), /start with/);
  assert.throws(() => nixpkgsMiningConfigFromEnv(nixpkgsEnv({ MINING_NIXPKGS_LIMIT: "0" })), /positive integer/);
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

test("resolves the nixpkgs branch to an immutable revision with git ls-remote", async () => {
  await fakeBinary("git", `printf '%s\\trefs/heads/nixos-unstable\\n' '${SHA}'`);
  const config = nixpkgsMiningConfigFromEnv(nixpkgsEnv());
  const resolved = await acquireNixpkgsRevision(config, { env: pathEnv() });
  assert.deepEqual(resolved, {
    revision: SHA,
    source: "git ls-remote https://github.com/NixOS/nixpkgs refs/heads/nixos-unstable",
  });
});

test("falls back to nix flake metadata when git ls-remote fails", async () => {
  await fakeBinary("git", "echo 'fatal: unable to access' >&2; exit 128");
  await fakeBinary("nix", `printf '%s' '{"locked":{"rev":"${SHA}"}}'`);
  const config = nixpkgsMiningConfigFromEnv(nixpkgsEnv());
  const resolved = await acquireNixpkgsRevision(config, { env: pathEnv() });
  assert.deepEqual(resolved, {
    revision: SHA,
    source: "nix flake metadata github:NixOS/nixpkgs/nixos-unstable",
  });
});

test("uses an explicitly pinned revision without touching git or nix", async () => {
  const config = nixpkgsMiningConfigFromEnv(nixpkgsEnv({ MINING_NIXPKGS_REVISION: SHA }));
  const resolved = await acquireNixpkgsRevision(config, {
    env: pathEnv(),
    run: async () => {
      throw new Error("must not run a command for a pinned revision");
    },
  });
  assert.deepEqual(resolved, { revision: SHA, source: "MINING_NIXPKGS_REVISION" });
});

test("rejects mutable or malformed revisions from every source", async () => {
  await fakeBinary("git", "printf '%s\\trefs/heads/nixos-unstable\\n' 'ref: refs/heads/nixos-unstable'");
  await fakeBinary("nix", "printf '%s' '{\"locked\":{\"rev\":\"short\"}}'");
  const config = nixpkgsMiningConfigFromEnv(nixpkgsEnv());
  await assert.rejects(
    acquireNixpkgsRevision(config, { env: pathEnv() }),
    /Unable to resolve an immutable nixpkgs revision/
  );
});

test("runs a bounded nix search against the explicit flake ref", async () => {
  const argsFile = join(binDir, "args.txt");
  await fakeBinary(
    "nix",
    `printf '%s\\n' "$@" > "$ARGS_FILE"\nprintf '%s' '{"legacyPackages.x86_64-linux.hello":{"name":"hello"}}'`
  );
  const search = createNixpkgsSearch(
    { revision: SHA, query: "postgresql", timeoutMs: 5000 },
    { env: pathEnv({ ARGS_FILE: argsFile }) }
  );
  const found = await search();
  assert.equal(found.success, true);
  assert.deepEqual(Object.keys(found.data), ["legacyPackages.x86_64-linux.hello"]);
  assert.deepEqual((await readFile(argsFile, "utf8")).trim().split("\n"), [
    "--extra-experimental-features",
    "nix-command flakes",
    "search",
    "--json",
    `github:NixOS/nixpkgs/${SHA}`,
    "postgresql",
  ]);
});

test("treats empty or invalid nix search output as a failure", async () => {
  await fakeBinary("nix", "printf '{}'");
  const empty = await createNixpkgsSearch({ revision: SHA, query: "", timeoutMs: 5000 }, { env: pathEnv() })();
  assert.equal(empty.success, false);
  assert.match(empty.error, /no packages/);

  await fakeBinary("nix", "printf 'not json'");
  const invalid = await createNixpkgsSearch({ revision: SHA, query: "", timeoutMs: 5000 }, { env: pathEnv() })();
  assert.equal(invalid.success, false);
  assert.match(invalid.error, /invalid JSON/);
});

test("surfaces nix search command errors and enforces the timeout", async () => {
  await fakeBinary("nix", "echo 'error: experimental Nix feature flakes is disabled' >&2; exit 1");
  const failed = await createNixpkgsSearch({ revision: SHA, query: "", timeoutMs: 5000 }, { env: pathEnv() })();
  assert.equal(failed.success, false);
  assert.match(failed.error, /experimental Nix feature flakes is disabled/);

  await fakeBinary("nix", "exec sleep 60");
  const timedOut = await createNixpkgsSearch({ revision: SHA, query: "", timeoutMs: 200 }, { env: pathEnv() })();
  assert.equal(timedOut.success, false);
  assert.match(timedOut.error, /timed out after 200ms/);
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

test("mines nixpkgs into the shared cache when the nixpkgs gate is on", async () => {
  await fakeBinary("git", `printf '%s\\trefs/heads/nixos-unstable\\n' '${SHA}'`);
  const dir = await mkdtemp(join(tmpdir(), "mining-nixpkgs-"));
  try {
    const summaryPath = join(dir, "summary.md");
    const logs = [];
    let captured;
    const evidence = await runScheduledMining({
      env: env({
        MINING_NIXPKGS_ENABLED: "true",
        MINING_NIXPKGS_QUERY: "postgresql",
        NIX_SUPER_SKILL_DATA_DIR: join(dir, "mining-cache"),
        PATH: pathEnv().PATH,
      }),
      createMiner: () => ({ syncAll: async () => [result({ documentsIndexed: 2 })] }),
      createNixpkgsMiner: (config) => {
        captured = config;
        return { syncAll: async () => [nixpkgsResult()] };
      },
      log: (line) => logs.push(line),
      summaryPath,
    });

    assert.equal(captured.revision, SHA);
    assert.equal(captured.channel, "nixos-unstable");
    assert.equal(captured.limit, 1000);
    assert.equal(captured.cacheDir, join(dir, "mining-cache"));
    assert.equal(typeof captured.search, "function");
    assert.equal(evidence.sources.length, 2);
    assert.equal(evidence.indexed, 4);
    const summary = await readFile(summaryPath, "utf8");
    assert.match(summary, new RegExp(`Nixpkgs revision: ${SHA}`));
    assert.ok(logs.some((line) => line.includes(`Nixpkgs revision: ${SHA}`)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mines GitHub only when the nixpkgs gate is off", async () => {
  const logs = [];
  const evidence = await runScheduledMining({
    env: env(),
    createMiner: () => ({ syncAll: async () => [result()] }),
    createNixpkgsMiner: () => {
      throw new Error("nixpkgs miner must not be created when its gate is off");
    },
    log: (line) => logs.push(line),
    summaryPath: "",
  });
  assert.equal(evidence.ok, true);
  assert.deepEqual(evidence.sources.map((source) => source.source), ["github:NixOS/nixpkgs"]);
  assert.ok(logs.some((line) => line.includes("Nixpkgs mining: skipped")));
});

test("mines nixpkgs only when no GitHub repositories are configured", async () => {
  await fakeBinary("git", `printf '%s\\trefs/heads/nixos-unstable\\n' '${SHA}'`);
  const dir = await mkdtemp(join(tmpdir(), "mining-nixpkgs-only-"));
  try {
    const logs = [];
    let githubMinerCreated = false;
    let captured;
    const evidence = await runScheduledMining({
      env: {
        MINING_NIXPKGS_ENABLED: "true",
        MINING_NIXPKGS_QUERY: "postgresql",
        NIX_SUPER_SKILL_DATA_DIR: join(dir, "mining-cache"),
        PATH: pathEnv().PATH,
      },
      createMiner: () => {
        githubMinerCreated = true;
        return { syncAll: async () => [result()] };
      },
      createNixpkgsMiner: (config) => {
        captured = config;
        return {
          syncAll: async () => {
            await mkdir(join(config.cacheDir, "nixpkgs", config.channel), { recursive: true });
            await writeFile(join(config.cacheDir, "nixpkgs", config.channel, "document.json"), "{}\n");
            return [nixpkgsResult()];
          },
        };
      },
      log: (line) => logs.push(line),
      summaryPath: "",
    });

    assert.equal(githubMinerCreated, false);
    assert.equal(captured.revision, SHA);
    assert.equal(evidence.ok, true);
    assert.deepEqual(evidence.sources.map((source) => source.source), ["nixpkgs:nixos-unstable"]);
    assert.ok(logs.some((line) => line.includes("GitHub mining: skipped")));
    // The nixpkgs-only pass still writes into the uploaded mining-cache path.
    assert.equal(
      await readFile(join(dir, "mining-cache", "nixpkgs", "nixos-unstable", "document.json"), "utf8"),
      "{}\n"
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fails fast when neither source is configured", async () => {
  await assert.rejects(
    runScheduledMining({ env: {}, log: () => {}, summaryPath: "" }),
    /No mining sources are enabled/
  );
});

test("fails the run when no immutable nixpkgs revision can be resolved", async () => {
  await fakeBinary("git", "echo 'fatal: unable to access' >&2; exit 128");
  await fakeBinary("nix", "echo 'error: unable to fetch' >&2; exit 1");
  const dir = await mkdtemp(join(tmpdir(), "mining-revision-"));
  try {
    const summaryPath = join(dir, "summary.md");
    await assert.rejects(
      runScheduledMining({
        env: env({ MINING_NIXPKGS_ENABLED: "true", MINING_NIXPKGS_QUERY: "postgresql", PATH: pathEnv().PATH }),
        createMiner: () => ({ syncAll: async () => [result()] }),
        log: () => {},
        summaryPath,
      }),
      /nixpkgs:nixos-unstable/
    );
    const summary = await readFile(summaryPath, "utf8");
    assert.match(summary, /Result: \*\*failed\*\*/);
    assert.match(summary, /Unable to resolve an immutable nixpkgs revision/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fails on a partial nixpkgs result and redacts token-shaped errors", async () => {
  await fakeBinary("git", `printf '%s\\trefs/heads/nixos-unstable\\n' '${SHA}'`);
  const dir = await mkdtemp(join(tmpdir(), "mining-partial-nixpkgs-"));
  try {
    const summaryPath = join(dir, "summary.md");
    await assert.rejects(
      runScheduledMining({
        env: env({ MINING_NIXPKGS_ENABLED: "true", MINING_NIXPKGS_QUERY: "postgresql", PATH: pathEnv().PATH }),
        createMiner: () => ({ syncAll: async () => [result()] }),
        createNixpkgsMiner: () => ({
          syncAll: async () => [nixpkgsResult({
            partial: true,
            errors: ["leaked ghp_abcdefghijklmnopqrstuvwxyz0123456789"],
          })],
        }),
        log: () => {},
        summaryPath,
      }),
      /partial result/
    );
    const summary = await readFile(summaryPath, "utf8");
    assert.ok(!summary.includes("ghp_abcdefghijklmnopqrstuvwxyz0123456789"));
    assert.match(summary, /<redacted>/);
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
