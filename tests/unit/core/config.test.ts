import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig, FullConfigSchema, KnowledgeGraphConfigSchema, MiningConfigSchema } from "../../../src/core/config.js";

describe("Config", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "nix-super-skill-config-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("should load default config", () => {
    const config = loadConfig({ env: {} });
    expect(config).toBeDefined();
    expect(config.nix.nixBinary).toBe("nix");
    expect(config.nix.sandbox).toBe(true);
    expect(config.nix.direnvExec).toBe(false);
    expect(config.knowledgeGraph.embeddingsModel).toBe("nomic-embed-text-v1");
    expect(config.updater.autoUpdate).toBe(true);
  });

  it("should validate config schema", () => {
    const validConfig = {
      nix: { nixBinary: "nix", experimentalFeatures: ["flakes"], sandbox: true, maxBuildTime: 300000 },
      knowledgeGraph: { embeddingsModel: "nomic-embed-text-v1", vectorDb: "sqlite-vec", graphDb: "kuzu", dataDir: "~/.cache", chunkSize: 512, chunkOverlap: 50, topK: 10, graphDepth: 2 },
      updater: { autoUpdate: true, updateInterval: "24h" },
      cache: { ttl: "7d", maxSize: "2GB" },
      logging: { level: "info", prettyPrint: false },
    };
    const result = FullConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
  });

  it("should reject invalid config", () => {
    const invalidConfig = {
      nix: { nixBinary: "nix", experimentalFeatures: ["flakes"], sandbox: true, maxBuildTime: -1 },
      knowledgeGraph: { embeddingsModel: "nomic-embed-text-v1", vectorDb: "sqlite-vec", graphDb: "kuzu", dataDir: "~/.cache", chunkSize: 512, chunkOverlap: 50, topK: 10, graphDepth: 2 },
      updater: { autoUpdate: true, updateInterval: "24h" },
      cache: { ttl: "7d", maxSize: "2GB" },
      logging: { level: "info", prettyPrint: false },
    };
    const result = FullConfigSchema.safeParse(invalidConfig);
    expect(result.success).toBe(false);
  });

  it("loads YAML and applies environment variables with higher precedence", async () => {
    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, `
nix:
  nixBinary: /file/nix
  sandbox: false
  maxBuildTime: 1000
  experimentalFeatures: [flakes]
knowledgeGraph:
  dataDir: ~/nix-data
  chunkSize: 100
  chunkOverlap: 20
  topK: 5
  graphDepth: 3
updater:
  githubToken: file-token
logging:
  level: warn
`);
    const config = loadConfig({
      configPath,
      env: {
        NIX_SUPER_SKILL_NIX_BINARY: "/env/nix",
        NIX_SUPER_SKILL_MAX_BUILD_TIME: "2000",
        NIX_SUPER_SKILL_DIRENV_EXEC: "true",
        GITHUB_TOKEN: "environment-token",
      },
    });

    expect(config.nix.nixBinary).toBe("/env/nix");
    expect(config.nix.sandbox).toBe(false);
    expect(config.nix.maxBuildTime).toBe(2000);
    expect(config.nix.direnvExec).toBe(true);
    expect(config.nix.experimentalFeatures).toEqual(["flakes"]);
    expect(config.knowledgeGraph.dataDir).toBe(resolve(homedir(), "nix-data"));
    expect(config.knowledgeGraph.topK).toBe(5);
    expect(config.knowledgeGraph.graphDepth).toBe(3);
    expect(config.updater.githubToken).toBe("environment-token");
    expect(config.logging.level).toBe("warn");
  });

  it("expands home directories and parses environment lists", async () => {
    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, "");
    const config = loadConfig({
      configPath,
      env: {
        NIX_SUPER_SKILL_NIX_BINARY: "~/bin/nix",
        NIX_SUPER_SKILL_EXPERIMENTAL_FEATURES: "flakes, nix-command",
        NIX_SUPER_SKILL_DATA_DIR: "~/custom-data",
      },
    });
    expect(config.nix.nixBinary).toBe(resolve(homedir(), "bin/nix"));
    expect(config.nix.experimentalFeatures).toEqual(["flakes", "nix-command"]);
    expect(config.knowledgeGraph.dataDir).toBe(resolve(homedir(), "custom-data"));
  });

  it("accepts explicit package metadata on mining repositories", () => {
    const repository = { owner: "o", repo: "r", paths: ["flake.nix"], packages: ["postgresql"] };
    expect(MiningConfigSchema.safeParse({ github: { repositories: [repository] } }).success).toBe(true);
    expect(MiningConfigSchema.safeParse({ github: { repositories: [{ ...repository, packages: [""] }] } }).success).toBe(false);
  });

  it("rejects chunk overlap greater than or equal to chunk size", () => {
    const result = KnowledgeGraphConfigSchema.safeParse({ chunkSize: 100, chunkOverlap: 100 });
    expect(result.success).toBe(false);
  });

  it("defaults minScore to the historical 0.1 cutoff", () => {
    expect(KnowledgeGraphConfigSchema.parse({}).minScore).toBe(0.1);
    expect(loadConfig({ env: {} }).knowledgeGraph.minScore).toBe(0.1);
  });

  it("accepts minScore in -1..1 and rejects values outside it", () => {
    for (const minScore of [-1, 0, 0.25, 1]) {
      expect(KnowledgeGraphConfigSchema.safeParse({ minScore }).success).toBe(true);
    }
    for (const minScore of [-1.01, 1.01, Number.NaN]) {
      expect(KnowledgeGraphConfigSchema.safeParse({ minScore }).success).toBe(false);
    }
  });

  it("reads minScore from the environment", async () => {
    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, "");
    const config = loadConfig({ configPath, env: { NIX_SUPER_SKILL_MIN_SCORE: "0.25" } });
    expect(config.knowledgeGraph.minScore).toBe(0.25);
  });

  it("defaults vectorBackend to SQLite and keeps JSON as an explicit opt-out", async () => {
    expect(KnowledgeGraphConfigSchema.parse({}).vectorBackend).toBe("sqlite");
    expect(loadConfig({ env: {} }).knowledgeGraph.vectorBackend).toBe("sqlite");

    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, "knowledgeGraph:\n  vectorBackend: json\n");
    expect(loadConfig({ configPath, env: {} }).knowledgeGraph.vectorBackend).toBe("json");

    await writeFile(configPath, "");
    expect(loadConfig({ configPath, env: { NIX_SUPER_SKILL_VECTOR_BACKEND: "json" } }).knowledgeGraph.vectorBackend).toBe(
      "json"
    );
  });

  it("accepts vectorBackend from YAML and the environment, and rejects unknown values", async () => {
    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, "knowledgeGraph:\n  vectorBackend: sqlite\n");
    expect(loadConfig({ configPath, env: {} }).knowledgeGraph.vectorBackend).toBe("sqlite");

    await writeFile(configPath, "");
    const fromEnv = loadConfig({ configPath, env: { NIX_SUPER_SKILL_VECTOR_BACKEND: "sqlite" } });
    expect(fromEnv.knowledgeGraph.vectorBackend).toBe("sqlite");

    expect(KnowledgeGraphConfigSchema.safeParse({ vectorBackend: "sqlite-vec" }).success).toBe(false);
    expect(() =>
      loadConfig({ configPath, env: { NIX_SUPER_SKILL_VECTOR_BACKEND: "nope" } })
    ).toThrow("Invalid configuration");
  });

  it("reports invalid YAML with its path", async () => {
    const configPath = join(tempDir, "broken.yaml");
    await writeFile(configPath, "nix: [unterminated");
    expect(() => loadConfig({ configPath, env: {} })).toThrow(configPath);
  });

  it("rejects invalid environment values", async () => {
    const configPath = join(tempDir, "config.yaml");
    await writeFile(configPath, "");
    expect(() => loadConfig({
      configPath,
      env: { NIX_SUPER_SKILL_SANDBOX: "maybe" },
    })).toThrow("NIX_SUPER_SKILL_SANDBOX");
  });
});
