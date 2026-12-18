// Configuration loading with Zod validation

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const NixConfigSchema = z.object({
  nixBinary: z.string().default("nix"),
  experimentalFeatures: z.array(z.string()).default(["flakes", "nix-command", "ca-derivations"]),
  sandbox: z.boolean().default(true),
  maxBuildTime: z.number().int().positive().default(300000), // 5 min
  nixpkgsPath: z.string().optional(),
  // Wrap commands in `direnv exec <dir>` when the command cwd has an .envrc.
  direnvExec: z.boolean().default(false),
});

export const KnowledgeGraphConfigSchema = z.object({
  embeddingsModel: z.string().default("nomic-embed-text-v1"),
  vectorDb: z.enum(["sqlite-vec", "chroma", "qdrant"]).default("sqlite-vec"),
  graphDb: z.enum(["kuzu", "sqlite"]).default("sqlite"),
  dataDir: z.string().default("~/.cache/nix-super-skill"),
  chunkSize: z.number().int().positive().default(512),
  chunkOverlap: z.number().int().nonnegative().default(50),
  topK: z.number().int().positive().default(10),
  graphDepth: z.number().int().positive().default(2),
  // Minimum cosine similarity for vector search hits. Default matches the
  // historical hard-coded 0.1 cutoff; -1 disables the cutoff.
  minScore: z.number().min(-1).max(1).default(0.1),
  // Vector index persistence. "sqlite" (default) stores the index in
  // vector-store.sqlite and imports an existing vector-store.json on first
  // open; "json" keeps the historical single-file vector-store.json backend.
  vectorBackend: z.enum(["json", "sqlite"]).default("sqlite"),
}).superRefine((config, context) => {
  if (config.chunkOverlap >= config.chunkSize) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["chunkOverlap"],
      message: "chunkOverlap must be smaller than chunkSize",
    });
  }
});

export const MiningRepositorySchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  ref: z.string().min(1).optional(),
  paths: z.array(z.string().min(1)).min(1),
  // Explicit package associations for mined examples. Never inferred from text.
  packages: z.array(z.string().min(1)).optional(),
});

export const MiningConfigSchema = z.object({
  nixpkgs: z.object({
    channel: z.string().min(1),
    revision: z.string().min(1),
    query: z.string().default(""),
    limit: z.number().int().positive().default(1000),
    maxPackages: z.number().int().positive().optional(),
    cronExpression: z.string().min(1).optional(),
  }).optional(),
  github: z.object({
    repositories: z.array(MiningRepositorySchema).min(1),
    apiBaseUrl: z.string().min(1).optional(),
    maxFilesPerRepository: z.number().int().positive().optional(),
    maxBytesPerFile: z.number().int().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
    cronExpression: z.string().min(1).optional(),
  }).optional(),
});

export const UpdaterConfigSchema = z.object({
  autoUpdate: z.boolean().default(true),
  updateInterval: z.string().default("24h"),
  githubToken: z.string().optional(),
  mining: MiningConfigSchema.optional(),
});

export const CacheConfigSchema = z.object({
  ttl: z.string().default("7d"),
  maxSize: z.string().default("2GB"),
});

export const LoggingConfigSchema = z.object({
  level: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
  prettyPrint: z.boolean().default(false),
});

export const FullConfigSchema = z.object({
  nix: NixConfigSchema,
  knowledgeGraph: KnowledgeGraphConfigSchema,
  updater: UpdaterConfigSchema,
  cache: CacheConfigSchema,
  logging: LoggingConfigSchema,
});

export type FullConfig = z.infer<typeof FullConfigSchema>;

type Section = Record<string, unknown>;
type RawConfig = Partial<Record<"nix" | "knowledgeGraph" | "updater" | "cache" | "logging", Section>>;

export interface LoadConfigOptions {
  configPath?: string;
  env?: NodeJS.ProcessEnv;
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  return value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : value;
}

function parseBoolean(name: string, value: string): boolean {
  if (["true", "1"].includes(value.toLowerCase())) return true;
  if (["false", "0"].includes(value.toLowerCase())) return false;
  throw new Error(`${name} must be true/false or 1/0`);
}

function parseNumber(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a number`);
  return parsed;
}

function readConfigFile(path: string, required: boolean): RawConfig {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Unable to read configuration file ${path}: ${(error as Error).message}`);
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(source);
  } catch (error) {
    throw new Error(`Invalid YAML in configuration file ${path}: ${(error as Error).message}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Configuration file ${path} must contain a YAML object`);
  }

  const config = parsed as RawConfig;
  for (const section of ["nix", "knowledgeGraph", "updater", "cache", "logging"] as const) {
    const value = config[section];
    if (value !== undefined && (typeof value !== "object" || value === null || Array.isArray(value))) {
      throw new Error(`Configuration section ${section} in ${path} must be an object`);
    }
  }
  return config;
}

function environmentConfig(env: NodeJS.ProcessEnv): RawConfig {
  const config: Required<RawConfig> = { nix: {}, knowledgeGraph: {}, updater: {}, cache: {}, logging: {} };
  const assign = (section: Section, key: string, name: string, parse: (value: string) => unknown = (value) => value): void => {
    const value = env[name];
    if (value !== undefined) section[key] = parse(value);
  };

  assign(config.nix, "nixBinary", "NIX_SUPER_SKILL_NIX_BINARY");
  assign(config.nix, "nixpkgsPath", "NIX_SUPER_SKILL_NIXPKGS_PATH");
  assign(config.nix, "sandbox", "NIX_SUPER_SKILL_SANDBOX", (value) => parseBoolean("NIX_SUPER_SKILL_SANDBOX", value));
  assign(config.nix, "maxBuildTime", "NIX_SUPER_SKILL_MAX_BUILD_TIME", (value) => parseNumber("NIX_SUPER_SKILL_MAX_BUILD_TIME", value));
  assign(config.nix, "experimentalFeatures", "NIX_SUPER_SKILL_EXPERIMENTAL_FEATURES", (value) => value.split(/[\s,]+/).filter(Boolean));
  assign(config.nix, "direnvExec", "NIX_SUPER_SKILL_DIRENV_EXEC", (value) => parseBoolean("NIX_SUPER_SKILL_DIRENV_EXEC", value));
  assign(config.knowledgeGraph, "dataDir", "NIX_SUPER_SKILL_DATA_DIR");
  assign(config.knowledgeGraph, "embeddingsModel", "NIX_SUPER_SKILL_EMBEDDINGS_MODEL");
  assign(config.knowledgeGraph, "chunkSize", "NIX_SUPER_SKILL_CHUNK_SIZE", (value) => parseNumber("NIX_SUPER_SKILL_CHUNK_SIZE", value));
  assign(config.knowledgeGraph, "chunkOverlap", "NIX_SUPER_SKILL_CHUNK_OVERLAP", (value) => parseNumber("NIX_SUPER_SKILL_CHUNK_OVERLAP", value));
  assign(config.knowledgeGraph, "minScore", "NIX_SUPER_SKILL_MIN_SCORE", (value) => parseNumber("NIX_SUPER_SKILL_MIN_SCORE", value));
  assign(config.knowledgeGraph, "vectorBackend", "NIX_SUPER_SKILL_VECTOR_BACKEND");
  assign(config.updater, "autoUpdate", "NIX_SUPER_SKILL_AUTO_UPDATE", (value) => parseBoolean("NIX_SUPER_SKILL_AUTO_UPDATE", value));
  assign(config.updater, "updateInterval", "NIX_SUPER_SKILL_UPDATE_INTERVAL");
  assign(config.updater, "githubToken", "NIX_SUPER_SKILL_GITHUB_TOKEN");
  if (!config.updater["githubToken"] && env["GITHUB_TOKEN"]) config.updater["githubToken"] = env["GITHUB_TOKEN"];
  assign(config.cache, "ttl", "NIX_SUPER_SKILL_CACHE_TTL");
  assign(config.cache, "maxSize", "NIX_SUPER_SKILL_CACHE_MAX_SIZE");
  assign(config.logging, "level", "NIX_SUPER_SKILL_LOG_LEVEL");
  assign(config.logging, "prettyPrint", "NIX_SUPER_SKILL_LOG_PRETTY", (value) => parseBoolean("NIX_SUPER_SKILL_LOG_PRETTY", value));
  return config;
}

export function loadConfig(options: LoadConfigOptions = {}): FullConfig {
  const env = options.env ?? process.env;
  const envPath = env["NIX_SUPER_SKILL_CONFIG"];
  const configPath = expandHome(options.configPath ?? envPath ?? "~/.config/nix-super-skill/config.yaml");
  const file = readConfigFile(configPath, options.configPath !== undefined || envPath !== undefined);
  const environment = environmentConfig(env);

  try {
    const config = FullConfigSchema.parse({
      nix: { ...file.nix, ...environment.nix },
      knowledgeGraph: { ...file.knowledgeGraph, ...environment.knowledgeGraph },
      updater: { ...file.updater, ...environment.updater },
      cache: { ...file.cache, ...environment.cache },
      logging: { ...file.logging, ...environment.logging },
    });
    config.nix.nixBinary = expandHome(config.nix.nixBinary);
    if (config.nix.nixpkgsPath) config.nix.nixpkgsPath = expandHome(config.nix.nixpkgsPath);
    config.knowledgeGraph.dataDir = expandHome(config.knowledgeGraph.dataDir);
    return config;
  } catch (error) {
    throw new Error(`Invalid configuration from ${configPath} and environment: ${(error as Error).message}`);
  }
}
