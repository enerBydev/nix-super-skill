import { describe, it, expect } from "vitest";
import { loadConfig, FullConfigSchema } from "../../../src/core/config.js";

describe("Config", () => {
  it("should load default config", () => {
    const config = loadConfig();
    expect(config).toBeDefined();
    expect(config.nix.nixBinary).toBe("nix");
    expect(config.nix.sandbox).toBe(true);
    expect(config.knowledgeGraph.embeddingsModel).toBe("nomic-embed-text");
    expect(config.updater.autoUpdate).toBe(true);
  });

  it("should validate config schema", () => {
    const validConfig = {
      nix: { nixBinary: "nix", experimentalFeatures: ["flakes"], sandbox: true, maxBuildTime: 300000 },
      knowledgeGraph: { embeddingsModel: "nomic-embed-text", vectorDb: "sqlite-vec", graphDb: "kuzu", dataDir: "~/.cache", chunkSize: 512, chunkOverlap: 50, topK: 10, graphDepth: 2 },
      updater: { autoUpdate: true, updateInterval: "24h", nixpkgsChannels: ["nixos-unstable"] },
      cache: { ttl: "7d", maxSize: "2GB" },
      logging: { level: "info", prettyPrint: false },
    };
    const result = FullConfigSchema.safeParse(validConfig);
    expect(result.success).toBe(true);
  });

  it("should reject invalid config", () => {
    const invalidConfig = {
      nix: { nixBinary: "nix", experimentalFeatures: ["flakes"], sandbox: true, maxBuildTime: -1 },
      knowledgeGraph: { embeddingsModel: "nomic-embed-text", vectorDb: "sqlite-vec", graphDb: "kuzu", dataDir: "~/.cache", chunkSize: 512, chunkOverlap: 50, topK: 10, graphDepth: 2 },
      updater: { autoUpdate: true, updateInterval: "24h", nixpkgsChannels: ["nixos-unstable"] },
      cache: { ttl: "7d", maxSize: "2GB" },
      logging: { level: "info", prettyPrint: false },
    };
    const result = FullConfigSchema.safeParse(invalidConfig);
    expect(result.success).toBe(false);
  });
});