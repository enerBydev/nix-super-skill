import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { fileURLToPath } from "url";
import { NixExecutor } from "../../../src/core/nix-executor.js";
import { NixIndexer } from "../../../src/core/nix-indexer.js";
import { successResult, errorResult } from "../../../src/core/types.js";

const config = {
  nixBinary: "nix",
  experimentalFeatures: ["flakes", "nix-command"],
  sandbox: true,
  maxBuildTime: 1000,
};

const nixpkgsFixture = fileURLToPath(new URL("../../fixtures/nixpkgs", import.meta.url));

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nix-indexer-"));
  tempDirs.push(dir);
  return dir;
}

function mockEmptyExecutor(): void {
  vi.spyOn(NixExecutor.prototype, "search").mockResolvedValue(successResult({}));
  vi.spyOn(NixExecutor.prototype, "option").mockResolvedValue(successResult(""));
}

describe("NixIndexer", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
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
    expect(indexer.getModuleIndexStatus()).toMatchObject({
      state: "disabled",
      indexedFiles: 0,
      skippedFiles: 0,
    });
    expect(indexer.isIndexed()).toBe(true);
  });

  it("indexes NixOS module options from the configured nixpkgs path", async () => {
    mockEmptyExecutor();

    const indexer = new NixIndexer({ ...config, nixpkgsPath: nixpkgsFixture });
    await indexer.index();

    expect(indexer.getStats()).toEqual({ packages: 0, options: 0, modules: 1 });
    const module = indexer.getModule("services/demo");
    expect(module).toBeDefined();
    expect(module?.description).toBe("demo service");
    expect(module?.options).toEqual([
      "services.demo.enable",
      "services.demo.port",
      "services.demo.package",
      "services.demo.nested.label",
    ]);
    expect(indexer.searchModules("port")).toHaveLength(1);
    expect(indexer.searchModules("demo service")).toHaveLength(1);
    expect(indexer.getModuleIndexStatus()).toMatchObject({
      state: "indexed",
      indexedFiles: 1,
      skippedFiles: 0,
      truncated: false,
    });
  });

  it("bounds module indexing and does not follow symlinks", async () => {
    const root = await makeTempDir();
    const modulesDir = join(root, "nixos", "modules");
    await mkdir(modulesDir, { recursive: true });

    const outsideDir = join(root, "outside");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(
      join(outsideDir, "evil.nix"),
      '{ lib, ... }: { options.services.evil.enable = lib.mkEnableOption "evil"; }\n'
    );
    for (const name of ["a", "b", "c"]) {
      await writeFile(
        join(modulesDir, `${name}.nix`),
        `{ lib, ... }: { options.services.${name}.enable = lib.mkEnableOption "${name}"; }\n`
      );
    }
    await writeFile(join(modulesDir, "README.txt"), "not a module\n");
    await symlink(outsideDir, join(modulesDir, "0-link"));

    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, nixpkgsPath: root, moduleFileLimit: 3 });
    await indexer.index();

    // 0-link is examined but skipped, a.nix and b.nix are indexed, then the
    // limit is reached before c.nix.
    expect(indexer.getStats().modules).toBe(2);
    expect(indexer.getModule("a")).toBeDefined();
    expect(indexer.getModule("b")).toBeDefined();
    expect(indexer.getModule("0-link")).toBeUndefined();
    expect(indexer.getAllModules().some((module) => module.options.some((option) => option.includes("evil")))).toBe(false);
    expect(indexer.getModuleIndexStatus()).toMatchObject({
      state: "indexed",
      indexedFiles: 2,
      skippedFiles: 1,
      truncated: true,
    });
  });

  it("skips module files larger than the configured size limit", async () => {
    const root = await makeTempDir();
    const modulesDir = join(root, "nixos", "modules");
    await mkdir(modulesDir, { recursive: true });
    await writeFile(
      join(modulesDir, "big.nix"),
      `{ lib, ... }: { options.services.big.enable = lib.mkEnableOption "${"x".repeat(200)}"; }\n`
    );

    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, nixpkgsPath: root, moduleMaxFileSize: 64 });
    await indexer.index();

    expect(indexer.getStats().modules).toBe(0);
    expect(indexer.getModuleIndexStatus()).toMatchObject({
      state: "indexed",
      indexedFiles: 0,
      skippedFiles: 1,
    });
  });

  it("reports module indexing as unavailable when the configured path does not exist", async () => {
    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, modulePath: "/nonexistent/nixos/modules" });
    await indexer.index();

    expect(indexer.isIndexed()).toBe(true);
    expect(indexer.getStats().modules).toBe(0);
    expect(indexer.getModuleIndexStatus().state).toBe("unavailable");
  });

  it("exposes the option and module lookup APIs and is idempotent", async () => {
    vi.spyOn(NixExecutor.prototype, "search").mockResolvedValue(successResult({}));
    vi.spyOn(NixExecutor.prototype, "option").mockResolvedValue(successResult({
      "services.nginx.enable": {
        name: "services.nginx.enable",
        type: "boolean",
        description: "Whether to enable nginx.",
        declarations: ["nixos/modules/services/web-servers/nginx.nix"],
      },
    }));

    const indexer = new NixIndexer({
      ...config,
      modulePath: join(nixpkgsFixture, "nixos", "modules"),
    });
    await indexer.index();
    await indexer.index();

    expect(indexer.getOption("services.nginx.enable")?.type).toBe("boolean");
    expect(indexer.searchOptions("nginx")).toHaveLength(1);
    expect(indexer.getAllOptions()).toHaveLength(1);
    expect(indexer.searchModules("does-not-exist")).toHaveLength(0);
    expect(indexer.getModule("does-not-exist")).toBeUndefined();
    expect(indexer.getAllModules()).toHaveLength(1);

    const status = indexer.getModuleIndexStatus();
    status.state = "error";
    expect(indexer.getModuleIndexStatus().state).toBe("indexed");
  });

  it("keeps package and option indexing failures out of the caches", async () => {
    vi.spyOn(NixExecutor.prototype, "search").mockResolvedValue(errorResult("search failed"));
    vi.spyOn(NixExecutor.prototype, "option").mockResolvedValue(errorResult("option failed"));

    const indexer = new NixIndexer({ ...config });
    await indexer.index();

    expect(indexer.getStats()).toEqual({ packages: 0, options: 0, modules: 0 });
    expect(indexer.getModuleIndexStatus().state).toBe("disabled");
    expect(indexer.isIndexed()).toBe(true);
  });

  it("reports module indexing as unavailable when the module path is not a directory", async () => {
    const root = await makeTempDir();
    const file = join(root, "modules.nix");
    await writeFile(file, "{ }\n");

    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, modulePath: file });
    await indexer.index();

    const status = indexer.getModuleIndexStatus();
    expect(status.state).toBe("unavailable");
    expect(status.reason).toContain("not a directory");
  });

  it("stops descending at the maximum module directory depth", async () => {
    const root = await makeTempDir();
    let directory = join(root, "nixos", "modules");
    for (let i = 0; i < 34; i++) {
      directory = join(directory, `d${i}`);
    }
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "deep.nix"),
      '{ lib, ... }: { options.services.deep.enable = lib.mkEnableOption "deep"; }\n'
    );

    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, nixpkgsPath: root });
    await indexer.index();

    expect(indexer.getStats().modules).toBe(0);
    const status = indexer.getModuleIndexStatus();
    expect(status.state).toBe("indexed");
    expect(status.skippedFiles).toBeGreaterThan(0);
  });

  it("indexes modules that declare no options", async () => {
    const root = await makeTempDir();
    const modulesDir = join(root, "nixos", "modules");
    await mkdir(modulesDir, { recursive: true });
    await writeFile(join(modulesDir, "empty.nix"), "{ ... }: { }\n");
    await writeFile(join(modulesDir, "README.txt"), "not a module\n");

    mockEmptyExecutor();
    const indexer = new NixIndexer({ ...config, nixpkgsPath: root });
    await indexer.index();

    expect(indexer.getModule("empty")).toMatchObject({
      name: "empty",
      description: "",
      options: [],
    });
    expect(indexer.getStats().modules).toBe(1);
  });
});
