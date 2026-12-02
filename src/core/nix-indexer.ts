// Local nixpkgs indexer for packages, options, modules

import { NixExecutor } from "./nix-executor.js";
import { NixConfig } from "./types.js";
import { getLogger } from "./logger.js";
import { withSpan } from "./tracing.js";

const logger = getLogger();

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

export class NixIndexer {
  private executor: NixExecutor;
  private packageCache: Map<string, PackageIndexEntry> = new Map();
  private optionCache: Map<string, OptionIndexEntry> = new Map();
  private moduleCache: Map<string, ModuleIndexEntry> = new Map();
  private indexed = false;
  private indexLimit: number;
  private packageQuery: string;

  constructor(config: NixConfig & { indexLimit?: number; packageQuery?: string }) {
    this.executor = new NixExecutor(config);
    this.indexLimit = config.indexLimit ?? 100000;
    this.packageQuery = config.packageQuery ?? "^";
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
    // NixOS modules are harder to index generically
    // For now, we index known module paths
    const knownModules = [
      "nixos/modules/services/databases/postgresql.nix",
      "nixos/modules/services/web-servers/nginx.nix",
      // ... more
    ];

    for (const _modulePath of knownModules) {
  void _modulePath;
      // Parse module file for options
      // This is a placeholder for actual implementation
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

  getPackage(name: string): PackageIndexEntry | undefined {
    return this.packageCache.get(name);
  }

  getOption(name: string): OptionIndexEntry | undefined {
    return this.optionCache.get(name);
  }

  getAllPackages(): PackageIndexEntry[] {
    return Array.from(this.packageCache.values());
  }

  getAllOptions(): OptionIndexEntry[] {
    return Array.from(this.optionCache.values());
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