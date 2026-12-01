import { describe, it, expect } from "vitest";
import { NixIndexer } from "../../src/core/nix-indexer.js";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

let nixAvailable = false;

describe("Indexer Performance Benchmarks", () => {
  it.skipIf(!nixAvailable)("should index packages in under 5s", async () => {
    const indexer = new NixIndexer({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 30000,
    });

    const start = Date.now();
    await indexer.index();
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(5000);
  }, 30000);

  it.skipIf(!nixAvailable)("should search packages in under 100ms", () => {
    const indexer = new NixIndexer({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 30000,
    });

    const start = Date.now();
    indexer.searchPackages("postgresql", 10);
    const duration = Date.now() - start;

    expect(duration).toBeLessThan(100);
  }, 5000);
});