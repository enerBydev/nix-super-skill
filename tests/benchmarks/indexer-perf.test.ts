import { describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import { NixIndexer } from "../../src/core/nix-indexer.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

describe("Indexer Performance Benchmarks", () => {
  it.skipIf(!nixAvailable)("indexes a bounded package set in under 120s", async () => {
    const indexer = new NixIndexer({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 120000,
      indexLimit: 10,
      packageQuery: "postgresql",
    });

    const start = Date.now();
    await indexer.index();
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(120000);
    expect(indexer.getStats().packages).toBeGreaterThan(0);
  }, 120000);

  it("searches the populated package cache in under 100ms", async () => {
    const indexer = new NixIndexer({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 120000,
      indexLimit: 10,
      packageQuery: "postgresql",
    });
    await indexer.index();
    expect(indexer.getStats().packages).toBeGreaterThan(0);

    const start = Date.now();
    indexer.searchPackages("postgresql", 10);
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(100);
  }, 120000);
});
