// Local nixpkgs indexer for packages, options, modules

import { lstat, readdir, readFile, stat } from "fs/promises";
import { join, relative, resolve, sep } from "path";
import { NixExecutor } from "./nix-executor.js";
import { NixConfig } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";
import { parseNixModuleOptions } from "./nix-module-parser.js";

const logger = getLogger();

const DEFAULT_MODULE_FILE_LIMIT = 20_000;
const DEFAULT_MODULE_MAX_FILE_SIZE = 1024 * 1024; // 1 MiB
const MAX_MODULE_DIRECTORY_DEPTH = 32;

export interface PackageIndexEntry {
  name: string;
  version: string;
  description: string;
  homepage?: string;
  license?: string;
  platforms: string[];
  maintainers: string[];
  position: string; // file path in nixpkgs
}

export interface OptionIndexEntry {
  name: string;
  type: string;
  description: string;
  default?: string;
  example?: string;
  declarations: string[]; // file paths
  module?: string;
}

export interface ModuleIndexEntry {
  name: string;
  description: string;
  options: string[];
  file: string;
}

export type ModuleIndexState = "pending" | "indexed" | "disabled" | "unavailable" | "error";

export interface ModuleIndexStatus {
  state: ModuleIndexState;
  path?: string;
  indexedFiles: number;
  skippedFiles: number;
  truncated: boolean;
  reason?: string;
}

export interface NixIndexerOptions {
  indexLimit?: number;
  packageQuery?: string;
  /** Explicit NixOS module directory. Defaults to `<nixpkgsPath>/nixos/modules`. */
  modulePath?: string;
  /** Maximum number of files examined while indexing modules. */
  moduleFileLimit?: number;
  /** Maximum size in bytes of a module file that will be read. */
  moduleMaxFileSize?: number;
}

export class NixIndexer {
  private executor: NixExecutor;
  private packageCache: Map<string, PackageIndexEntry> = new Map();
  private optionCache: Map<string, OptionIndexEntry> = new Map();
  private moduleCache: Map<string, ModuleIndexEntry> = new Map();
  private indexed = false;
  private indexLimit: number;
  private packageQuery: string;
  private modulePath?: string;
  private moduleFileLimit: number;
  private moduleMaxFileSize: number;
  private moduleStatus: ModuleIndexStatus;

  constructor(config: NixConfig & NixIndexerOptions) {
    this.executor = new NixExecutor(config);
    this.indexLimit = config.indexLimit ?? 100000;
    this.packageQuery = config.packageQuery ?? "^";
    this.moduleFileLimit = config.moduleFileLimit ?? DEFAULT_MODULE_FILE_LIMIT;
    this.moduleMaxFileSize = config.moduleMaxFileSize ?? DEFAULT_MODULE_MAX_FILE_SIZE;

    const nixpkgsPath = config.nixpkgsPath?.trim();
    const modulePath = config.modulePath?.trim() || (nixpkgsPath ? join(nixpkgsPath, "nixos", "modules") : undefined);
    this.modulePath = modulePath ? resolve(modulePath) : undefined;
    this.moduleStatus = this.modulePath
      ? { state: "pending", path: this.modulePath, indexedFiles: 0, skippedFiles: 0, truncated: false }
      : {
          state: "disabled",
          indexedFiles: 0,
          skippedFiles: 0,
          truncated: false,
          reason: "nixpkgsPath is not configured; set nixpkgsPath or modulePath to index NixOS modules",
        };
  }

  isIndexed(): boolean {
    return this.indexed;
  }

  async index(): Promise<void> {
    if (this.indexed) return;

    return withSpan("nix.indexer.full", async (_span) => {
      logger.info("Starting nixpkgs indexing...");

      // Index packages
      await this.indexPackages();

      // Index options
      await this.indexOptions();

      // Index modules
      await this.indexModules();

      this.indexed = true;
      logger.info({
        packages: this.packageCache.size,
        options: this.optionCache.size,
        modules: this.moduleCache.size,
        moduleIndex: this.moduleStatus.state,
      }, "Nixpkgs indexing complete");
    });
  }

  private async indexPackages(): Promise<void> {
    const result = await this.executor.search({
      query: this.packageQuery,
      type: "packages",
      limit: this.indexLimit,
    });

    if (result.success && result.data) {
      for (const [attribute, pkg] of Object.entries(result.data as Record<string, unknown>)) {
        const value = pkg as Partial<PackageIndexEntry>;
        const name = attribute.split(".").pop() ?? attribute;
        const entry: PackageIndexEntry = {
          name,
          version: value.version ?? "unknown",
          description: value.description ?? "",
          homepage: value.homepage,
          license: value.license,
          platforms: value.platforms ?? [],
          maintainers: value.maintainers ?? [],
          position: value.position ?? "",
        };
        this.packageCache.set(name, entry);
      }
    }
  }

  private async indexOptions(): Promise<void> {
    const result = await this.executor.option({ pattern: "*" });

    if (result.success && result.data && typeof result.data === "object") {
      for (const [name, opt] of Object.entries(result.data as Record<string, unknown>)) {
        const entry = opt as OptionIndexEntry;
        this.optionCache.set(name, entry);
      }
    }
  }

  private async indexModules(): Promise<void> {
    this.moduleCache.clear();
    const root = this.modulePath;

    if (!root) {
      this.moduleStatus = {
        state: "disabled",
        indexedFiles: 0,
        skippedFiles: 0,
        truncated: false,
        reason: "nixpkgsPath is not configured; set nixpkgsPath or modulePath to index NixOS modules",
      };
      logger.info(this.moduleStatus.reason);
      return;
    }

    let rootStat;
    try {
      rootStat = await stat(root);
    } catch (error) {
      this.moduleStatus = {
        state: "unavailable",
        path: root,
        indexedFiles: 0,
        skippedFiles: 0,
        truncated: false,
        reason: `NixOS module directory is not readable: ${(error as Error).message}`,
      };
      logger.warn(this.moduleStatus.reason);
      return;
    }

    if (!rootStat.isDirectory()) {
      this.moduleStatus = {
        state: "unavailable",
        path: root,
        indexedFiles: 0,
        skippedFiles: 0,
        truncated: false,
        reason: `NixOS module path is not a directory: ${root}`,
      };
      logger.warn(this.moduleStatus.reason);
      return;
    }

    const counters = { indexedFiles: 0, skippedFiles: 0, truncated: false, examinedFiles: 0 };
    try {
      await this.walkModuleDirectory(root, root, 0, counters);
      this.moduleStatus = {
        state: "indexed",
        path: root,
        indexedFiles: counters.indexedFiles,
        skippedFiles: counters.skippedFiles,
        truncated: counters.truncated,
      };
      logger.info({
        path: root,
        modules: this.moduleCache.size,
        indexedFiles: counters.indexedFiles,
        skippedFiles: counters.skippedFiles,
        truncated: counters.truncated,
      }, "NixOS module indexing complete");
    } catch (error) {
      this.moduleStatus = {
        state: "error",
        path: root,
        indexedFiles: counters.indexedFiles,
        skippedFiles: counters.skippedFiles,
        truncated: counters.truncated,
        reason: `NixOS module indexing failed: ${(error as Error).message}`,
      };
      logger.warn(this.moduleStatus.reason);
    }
  }

  private async walkModuleDirectory(
    root: string,
    directory: string,
    depth: number,
    counters: { indexedFiles: number; skippedFiles: number; truncated: boolean; examinedFiles: number }
  ): Promise<void> {
    if (depth > MAX_MODULE_DIRECTORY_DEPTH) {
      counters.skippedFiles++;
      return;
    }

    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      counters.skippedFiles++;
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isDirectory()) {
        await this.walkModuleDirectory(root, join(directory, entry.name), depth + 1, counters);
        if (counters.truncated) return;
        continue;
      }

      if (counters.examinedFiles >= this.moduleFileLimit) {
        counters.truncated = true;
        return;
      }
      counters.examinedFiles++;

      // Never follow symlinks: they can escape the bounded root or form cycles.
      if (entry.isSymbolicLink()) {
        counters.skippedFiles++;
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".nix")) continue;

      const fullPath = join(directory, entry.name);
      let fileStat;
      try {
        fileStat = await lstat(fullPath);
      } catch {
        counters.skippedFiles++;
        continue;
      }

      if (!fileStat.isFile() || fileStat.isSymbolicLink() || fileStat.size > this.moduleMaxFileSize) {
        counters.skippedFiles++;
        continue;
      }

      let source: string;
      try {
        source = await readFile(fullPath, "utf8");
      } catch {
        counters.skippedFiles++;
        continue;
      }

      const relativePath = relative(root, fullPath).split(sep).join("/");
      const name = relativePath.replace(/\.nix$/, "");
      const parsedOptions = parseNixModuleOptions(source);
      this.moduleCache.set(name, {
        name,
        description: parsedOptions.find((option) => option.description)?.description ?? "",
        options: parsedOptions.map((option) => option.name),
        file: fullPath,
      });
      counters.indexedFiles++;
    }
  }

  // Search methods

  searchPackages(query: string, limit = 20): PackageIndexEntry[] {
    const results: PackageIndexEntry[] = [];
    const lowerQuery = query.toLowerCase();

    for (const pkg of this.packageCache.values()) {
      if (
        pkg.name?.toLowerCase().includes(lowerQuery) ||
        pkg.description?.toLowerCase().includes(lowerQuery)
      ) {
        results.push(pkg);
        if (results.length >= limit) break;
      }
    }

    return results;
  }

  searchOptions(query: string, limit = 20): OptionIndexEntry[] {
    const results: OptionIndexEntry[] = [];
    const lowerQuery = query.toLowerCase();

    for (const opt of this.optionCache.values()) {
      if (
        opt.name?.toLowerCase().includes(lowerQuery) ||
        opt.description?.toLowerCase().includes(lowerQuery)
      ) {
        results.push(opt);
        if (results.length >= limit) break;
      }
    }

    return results;
  }

  searchModules(query: string, limit = 20): ModuleIndexEntry[] {
    const results: ModuleIndexEntry[] = [];
    const lowerQuery = query.toLowerCase();

    for (const module of this.moduleCache.values()) {
      if (
        module.name?.toLowerCase().includes(lowerQuery) ||
        module.description?.toLowerCase().includes(lowerQuery) ||
        module.options.some((option) => option.toLowerCase().includes(lowerQuery))
      ) {
        results.push(module);
        if (results.length >= limit) break;
      }
    }

    return results;
  }

  getPackage(name: string): PackageIndexEntry | undefined {
    return this.packageCache.get(name);
  }

  getOption(name: string): OptionIndexEntry | undefined {
    return this.optionCache.get(name);
  }

  getModule(name: string): ModuleIndexEntry | undefined {
    return this.moduleCache.get(name);
  }

  getAllPackages(): PackageIndexEntry[] {
    return Array.from(this.packageCache.values());
  }

  getAllOptions(): OptionIndexEntry[] {
    return Array.from(this.optionCache.values());
  }

  getAllModules(): ModuleIndexEntry[] {
    return Array.from(this.moduleCache.values());
  }

  getModuleIndexStatus(): ModuleIndexStatus {
    return { ...this.moduleStatus };
  }

  // Stats
  getStats(): { packages: number; options: number; modules: number } {
    return {
      packages: this.packageCache.size,
      options: this.optionCache.size,
      modules: this.moduleCache.size,
    };
  }
}