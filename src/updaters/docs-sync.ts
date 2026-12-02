// Documentation Auto-Sync - Fetches NixOS manual, nixpkgs manual, etc.

import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import { getLogger } from "../core/logger.js";
import { dataFreshness, updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";

const logger = getLogger();

export function extractText(content: string): string {
  const entities: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": "\"",
    "&#39;": "'",
    "&apos;": "'",
    "&nbsp;": " ",
  };
  return content
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|apos|nbsp);|&#39;/g, (entity) => entities[entity] ?? entity)
    .replace(/\s+/g, " ")
    .trim();
}

export interface DocSource {
  name: string;
  url: string;
  type: string;
  updateInterval: string;
}

export interface SyncResult {
  source: string;
  success: boolean;
  itemsIndexed: number;
  tookMs: number;
  error?: string;
}

export class DocsSync {
  private sources: DocSource[];
  private cacheDir: string;

  constructor(sources: DocSource[], cacheDir: string) {
    this.sources = sources;
    this.cacheDir = join(cacheDir, "docs");
  }

  async syncAll(): Promise<SyncResult[]> {
    const results: SyncResult[] = [];

    for (const source of this.sources) {
      const result = await this.syncSource(source);
      results.push(result);

      if (result.success) {
        dataFreshness.labels({ source: source.name }).set(Date.now() / 1000);
        updaterRunsTotal.labels({ updater: "docs-sync", status: "success" }).inc();
      } else {
        updaterRunsTotal.labels({ updater: "docs-sync", status: "failure" }).inc();
      }
    }

    return results;
  }

  private async syncSource(source: DocSource): Promise<SyncResult> {
    return withSpan("updater.docs-sync", async (span) => {
      const startTime = Date.now();
      span.setAttribute("source", source.name);
      span.setAttribute("type", source.type);

      try {
        logger.info({ source: source.name, url: source.url }, "Syncing documentation");

        await mkdir(this.cacheDir, { recursive: true });

        // Fetch documentation content
        const content = await this.fetchDocumentation(source);

        // Save to cache
        const cacheFile = join(this.cacheDir, `${source.name}.json`);
        await writeFile(cacheFile, JSON.stringify({
          source: source.name,
          url: source.url,
          type: source.type,
          fetchedAt: new Date().toISOString(),
          content,
        }));

        logger.info({ source: source.name, size: content.length }, "Documentation synced");

        return {
          source: source.name,
          success: true,
          itemsIndexed: 1,
          tookMs: Date.now() - startTime,
        };
      } catch (error) {
        logger.error({ source: source.name, error }, "Documentation sync failed");
        return {
          source: source.name,
          success: false,
          itemsIndexed: 0,
          tookMs: Date.now() - startTime,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  private async fetchDocumentation(source: DocSource): Promise<string> {
    try {
      const response = await fetch(source.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }
      return extractText(await response.text());
    } catch (error) {
      logger.error({ source: source.name, error }, "Failed to fetch documentation");
      throw error;
    }
  }
}

// Default NixOS documentation sources
export const DEFAULT_DOC_SOURCES: DocSource[] = [
  {
    name: "nixos-manual",
    url: "https://nixos.org/manual/nixos/stable/",
    type: "manual",
    updateInterval: "7d",
  },
  {
    name: "nixpkgs-manual",
    url: "https://nixos.org/manual/nixpkgs/stable/",
    type: "manual",
    updateInterval: "7d",
  },
  {
    name: "nix-manual",
    url: "https://nixos.org/manual/nix/stable/",
    type: "manual",
    updateInterval: "7d",
  },
];