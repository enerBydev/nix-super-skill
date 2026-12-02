import { afterEach, describe, expect, it, vi } from "vitest";
import { NixExecutor } from "../../../src/core/nix-executor.js";
import { NixIndexer } from "../../../src/core/nix-indexer.js";
import { successResult } from "../../../src/core/types.js";

const config = {
  nixBinary: "nix",
  experimentalFeatures: ["flakes", "nix-command"],
  sandbox: true,
  maxBuildTime: 1000,
};

describe("NixIndexer", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("indexes packages without treating text option output as JSON", async () => {
    const search = vi.spyOn(NixExecutor.prototype, "search").mockResolvedValue(successResult({
      postgresql: {
        name: "postgresql",
        version: "15.0",
        description: "PostgreSQL database",
        homepage: "https://postgresql.org",
        license: "PostgreSQL",
        platforms: ["x86_64-linux"],
        maintainers: [],
        position: "pkgs/postgresql.nix",
      },
      redis: {
        name: "redis",
        version: "7.0",
        description: "Redis key-value store",
        homepage: "https://redis.io",
        license: "BSD-3-Clause",
        platforms: ["x86_64-linux"],
        maintainers: [],
        position: "pkgs/redis.nix",
      },
    }));
    vi.spyOn(NixExecutor.prototype, "option").mockResolvedValue(successResult("plain text options"));

    const indexer = new NixIndexer({ ...config, indexLimit: 5 });
    await indexer.index();

    expect(search).toHaveBeenCalledWith({ query: "^", type: "packages", limit: 5 });
    expect(indexer.getStats()).toEqual({ packages: 2, options: 0, modules: 0 });
    expect(indexer.getPackage("postgresql")?.version).toBe("15.0");
    expect(indexer.searchPackages("database")).toHaveLength(1);
    expect(indexer.getAllPackages()).toHaveLength(2);
    expect(indexer.getAllOptions()).toHaveLength(0);
    expect(indexer.isIndexed()).toBe(true);
  });
});
