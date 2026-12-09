import { join } from "node:path";
import { createDocument } from "./content.js";
import { applySourceSync, diffSourceSync, loadSourceSync, saveSourceSync } from "./source-sync.js";
import { writeJsonAtomic } from "./storage.js";
import { IncomingSyncItem } from "./types.js";

export interface NixpkgsPackageMetadata {
  attributePath: string;
  name?: string;
  version?: string;
  description: string;
  homepage?: string;
  license?: string;
  platforms: string[];
  maintainers: string[];
  position?: string;
}

export interface NixpkgsSourceConfig {
  channel: string;
  revision: string;
  cacheDir: string;
  search: () => Promise<{ success: boolean; data?: Record<string, unknown>; error?: string }>;
  maxPackages?: number;
  now?: () => Date;
}

export interface NixpkgsSourceResult {
  source: string;
  success: boolean;
  partial: boolean;
  packagesIndexed: number;
  packagesUnchanged: number;
  packagesRemoved: number;
  skipped: number;
  errors: string[];
  tookMs: number;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizePackage(attributePath: string, raw: unknown): NixpkgsPackageMetadata | string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return `${attributePath}: metadata is not an object`;
  const value = raw as Record<string, unknown>;
  return {
    attributePath,
    name: optionalString(value["name"]),
    version: optionalString(value["version"]),
    description: optionalString(value["description"]) ?? "",
    homepage: optionalString(value["homepage"]),
    license: optionalString(value["license"]),
    platforms: strings(value["platforms"]),
    maintainers: strings(value["maintainers"]),
    position: optionalString(value["position"]),
  };
}

function packageMarkdown(metadata: NixpkgsPackageMetadata, channel: string): string {
  return [
    `# ${metadata.attributePath}`,
    `- name: ${metadata.name ?? metadata.attributePath.split(".").pop() ?? metadata.attributePath}`,
    `- version: ${metadata.version ?? "unknown"}`,
    `- description: ${metadata.description || "(none)"}`,
    `- homepage: ${metadata.homepage ?? "(none)"}`,
    `- license: ${metadata.license ?? "unknown"}`,
    `- platforms: ${metadata.platforms.join(", ") || "(unknown)"}`,
    `- maintainers: ${metadata.maintainers.join(", ") || "(unknown)"}`,
    `- channel: ${channel}`,
    `- position: ${metadata.position ?? "(unknown)"}`,
  ].join("\n");
}

function packageSourceUrl(position: string | undefined, revision: string): string {
  const clean = (position ?? "").replace(/:\d+(?::\d+)?$/, "").replace(/^\.\//, "");
  return clean
    ? `https://github.com/NixOS/nixpkgs/blob/${revision}/${clean}`
    : `https://github.com/NixOS/nixpkgs/tree/${revision}`;
}

export class NixpkgsSourceMiner {
  private config: Required<Pick<NixpkgsSourceConfig, "channel" | "revision" | "cacheDir" | "search" | "maxPackages">> &
    Pick<NixpkgsSourceConfig, "now">;

  constructor(config: NixpkgsSourceConfig) {
    this.config = {
      channel: config.channel,
      revision: config.revision,
      cacheDir: config.cacheDir,
      search: config.search,
      maxPackages: config.maxPackages ?? 1000,
      now: config.now,
    };
  }

  async syncAll(): Promise<NixpkgsSourceResult[]> {
    const start = Date.now();
    const source = `nixpkgs:${this.config.channel}`;
    const statePath = join(this.config.cacheDir, "nixpkgs", this.config.channel, "source-sync.json");
    const errors: string[] = [];
    let skipped = 0;

    try {
      const previous = await loadSourceSync(statePath);
      const search = await this.config.search();
      if (!search.success || !search.data) throw new Error(search.error ?? "nixpkgs search failed");

      const incoming: IncomingSyncItem[] = [];
      const entries = Object.entries(search.data);
      const selected = entries.slice(0, this.config.maxPackages);
      let enumerationComplete = true;
      if (selected.length < entries.length) {
        enumerationComplete = false;
        errors.push(`enumeration truncated: ${entries.length} packages returned, limit is ${this.config.maxPackages}`);
      }
      for (const [attributePath, raw] of selected) {
        const normalized = normalizePackage(attributePath, raw);
        if (typeof normalized === "string") {
          enumerationComplete = false;
          skipped += 1;
          errors.push(normalized);
          continue;
        }

        const document = createDocument({
          title: `nixpkgs:${attributePath}`,
          content: packageMarkdown(normalized, this.config.channel),
          mimeType: "text/markdown",
          provenance: {
            sourceType: "nixpkgs",
            sourceUrl: packageSourceUrl(normalized.position, this.config.revision),
            sourceIdentity: `nixpkgs:${this.config.channel}/${attributePath}`,
            revision: this.config.revision,
            fetchedAt: (this.config.now?.() ?? new Date()).toISOString(),
            license: normalized.license,
          },
          metadata: {
            // Match the package identity used by the local indexer: the attribute
            // leaf, not the versioned derivation name.
            packageName: attributePath.split(".").pop() ?? normalized.name ?? attributePath,
            attributePath,
            ...(normalized.version ? { version: normalized.version } : {}),
          },
          maxChars: 2000,
          overlap: 100,
        });
        await writeJsonAtomic(
          join(this.config.cacheDir, "nixpkgs", this.config.channel, "documents", `${document.id}.json`),
          document
        );
        incoming.push({ id: document.id, contentHash: document.contentHash, revision: this.config.revision });
      }

      const diff = diffSourceSync(previous, incoming);
      const state = applySourceSync(previous, incoming, {
        source,
        revision: this.config.revision,
        now: (this.config.now?.() ?? new Date()).toISOString(),
        allowRemovals: enumerationComplete,
      });
      await saveSourceSync(statePath, state);

      return [{
        source,
        success: incoming.length > 0,
        partial: !enumerationComplete,
        packagesIndexed: diff.added.length + diff.updated.length,
        packagesUnchanged: diff.unchanged.length,
        packagesRemoved: enumerationComplete ? diff.removed.length : 0,
        skipped,
        errors,
        tookMs: Date.now() - start,
      }];
    } catch (error) {
      return [{
        source,
        success: false,
        partial: false,
        packagesIndexed: 0,
        packagesUnchanged: 0,
        packagesRemoved: 0,
        skipped,
        errors: [...errors, error instanceof Error ? error.message : String(error)],
        tookMs: Date.now() - start,
      }];
    }
  }
}
