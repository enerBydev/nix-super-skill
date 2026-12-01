// Configuration schema with Zod validation

import { z } from "zod";

export const NixConfigSchema = z.object({
  nixBinary: z.string().default("nix"),
  experimentalFeatures: z.array(z.string()).default(["flakes", "nix-command", "ca-derivations"]),
  sandbox: z.boolean().default(true),
  maxBuildTime: z.number().int().positive().default(300000), // 5 min
  nixpkgsPath: z.string().optional(),
});

export const KnowledgeGraphConfigSchema = z.object({
  embeddingsModel: z.string().default("nomic-embed-text"),
  vectorDb: z.enum(["sqlite-vec", "chroma", "qdrant"]).default("sqlite-vec"),
  graphDb: z.enum(["kuzu", "sqlite"]).default("kuzu"),
  dataDir: z.string().default("~/.cache/nix-super-skill"),
  chunkSize: z.number().int().positive().default(512),
  chunkOverlap: z.number().int().nonnegative().default(50),
  topK: z.number().int().positive().default(10),
  graphDepth: z.number().int().positive().default(2),
});

export const UpdaterConfigSchema = z.object({
  autoUpdate: z.boolean().default(true),
  updateInterval: z.string().default("24h"),
  nixpkgsChannels: z.array(z.string()).default(["nixos-unstable", "nixos-24.11"]),
  githubToken: z.string().optional(),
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

export function loadConfig(): FullConfig {
  // Load from file, env vars, defaults
  const config = FullConfigSchema.parse({
    nix: {},
    knowledgeGraph: {},
    updater: {},
    cache: {},
    logging: {},
  });
  return config;
}