import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NixpkgsSourceMiner } from "../../../src/mining/nixpkgs-source.js";
import { loadSourceSync } from "../../../src/mining/source-sync.js";

let cacheDir: string;
const now = () => new Date("2026-01-01T00:00:00.000Z");

const packages = {
  "pkgs.postgresql": {
    name: "postgresql",
    version: "16.2",
    description: "A powerful, open source relational database system",
    homepage: "https://www.postgresql.org/",
    license: "PostgreSQL",
    platforms: ["x86_64-linux"],
    maintainers: ["alice"],
    position: "pkgs/servers/sql/postgresql/default.nix:12",
  },
  "pkgs.redis": {
    name: "redis",
    version: "7.2.4",
    description: "An open source, in-memory data store",
    platforms: ["x86_64-linux", "aarch64-linux"],
    maintainers: [],
    position: "pkgs/servers/redis/default.nix",
  },
};

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "nixpkgs-source-"));
});

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true });
});

function miner(data: Record<string, unknown>, revision = "rev1", maxPackages = 1000) {
  return new NixpkgsSourceMiner({
    channel: "nixos-unstable",
    revision,
    cacheDir,
    search: async () => ({ success: true, data }),
    maxPackages,
    now,
  });
}

describe("NixpkgsSourceMiner", () => {
  it("normalizes package metadata into persisted documents and incremental state", async () => {
    const [result] = await miner(packages).syncAll();
    expect(result).toMatchObject({ source: "nixpkgs:nixos-unstable", success: true, partial: false, packagesIndexed: 2 });

    const state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(state?.revision).toBe("rev1");
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    const documentsDir = join(cacheDir, "nixpkgs", "nixos-unstable", "documents");
    const documentFiles = await readdir(documentsDir);
    expect(documentFiles).toHaveLength(2);
    const documents = await Promise.all(documentFiles.map(async (file) =>
      JSON.parse(await readFile(join(documentsDir, file), "utf8")) as { metadata: Record<string, unknown> }
    ));
    expect(documents.map((document) => document.metadata["packageName"]).sort()).toEqual(["postgresql", "redis"]);
    expect(documents.map((document) => document.metadata["attributePath"]).sort()).toEqual(["pkgs.postgresql", "pkgs.redis"]);

    const [unchanged] = await miner(packages).syncAll();
    expect(unchanged).toMatchObject({ success: true, packagesIndexed: 0, packagesUnchanged: 2 });
  });

  it("skips malformed entries and keeps indexing valid packages", async () => {
    const [result] = await miner({ "pkgs.good": packages["pkgs.postgresql"], "pkgs.bad": null }).syncAll();
    expect(result).toMatchObject({ success: true, partial: true, packagesIndexed: 1, skipped: 1 });
    expect(result.errors.join(" ")).toContain("pkgs.bad: metadata is not an object");
  });

  it("reports a search failure without writing success state", async () => {
    const failing = new NixpkgsSourceMiner({
      channel: "nixos-unstable",
      revision: "rev1",
      cacheDir,
      search: async () => ({ success: false, error: "nix search failed" }),
      now,
    });
    const [result] = await failing.syncAll();
    expect(result).toMatchObject({ success: false, packagesIndexed: 0 });
    expect(result.errors.join(" ")).toContain("nix search failed");
  });

  it("withholds tombstones for malformed entries and removes only after a complete run", async () => {
    await miner(packages).syncAll();

    const [partial] = await miner({ "pkgs.postgresql": packages["pkgs.postgresql"], "pkgs.redis": null }).syncAll();
    expect(partial).toMatchObject({ success: true, partial: true, packagesRemoved: 0 });
    let state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(Object.values(state?.items ?? {}).some((item) => item.removedAt)).toBe(false);

    const [complete] = await miner({ "pkgs.postgresql": packages["pkgs.postgresql"] }).syncAll();
    expect(complete).toMatchObject({ success: true, partial: false, packagesRemoved: 1 });
    state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(Object.values(state?.items ?? {}).filter((item) => item.removedAt)).toHaveLength(1);
  });

  it("does not tombstone packages beyond the package cap", async () => {
    await miner(packages).syncAll();

    const [capped] = await miner(packages, "rev1", 1).syncAll();
    expect(capped).toMatchObject({ partial: true, packagesRemoved: 0 });
    const state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(Object.values(state?.items ?? {}).some((item) => item.removedAt)).toBe(false);
  });

  it("keeps identity stable when the revision changes with identical content", async () => {
    await miner(packages, "rev1").syncAll();

    const [second] = await miner(packages, "rev2").syncAll();
    expect(second).toMatchObject({ success: true, packagesIndexed: 0, packagesUnchanged: 2, packagesRemoved: 0 });

    const state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(state?.revision).toBe("rev2");
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(Object.values(state?.items ?? {}).every((item) => item.revision === "rev2" && !item.removedAt)).toBe(true);
    expect(await readdir(join(cacheDir, "nixpkgs", "nixos-unstable", "documents"))).toHaveLength(2);
  });

  it("marks the same attribute path as updated when its content changes", async () => {
    await miner(packages, "rev1").syncAll();

    const changed = {
      "pkgs.postgresql": { ...packages["pkgs.postgresql"], version: "17.0" },
      "pkgs.redis": packages["pkgs.redis"],
    };
    const [second] = await miner(changed, "rev2").syncAll();
    expect(second).toMatchObject({ success: true, packagesIndexed: 1, packagesUnchanged: 1, packagesRemoved: 0 });

    const state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(await readdir(join(cacheDir, "nixpkgs", "nixos-unstable", "documents"))).toHaveLength(2);
  });

  it("records a removed package as a tombstone", async () => {
    await miner(packages).syncAll();
    const [second] = await miner({ "pkgs.postgresql": packages["pkgs.postgresql"] }).syncAll();
    expect(second).toMatchObject({ success: true, packagesRemoved: 1 });

    const state = await loadSourceSync(join(cacheDir, "nixpkgs", "nixos-unstable", "source-sync.json"));
    expect(Object.values(state?.items ?? {}).some((item) => item.removedAt)).toBe(true);
  });

  it("honors the package cap", async () => {
    const [result] = await miner(packages, "rev1", 1).syncAll();
    expect(result.packagesIndexed).toBe(1);
  });
});
