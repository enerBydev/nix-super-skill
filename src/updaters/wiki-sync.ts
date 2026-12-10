// Wiki Auto-Sync - Scrapes nixos.wiki via MediaWiki API

import { mkdir, writeFile } from "fs/promises";
import { join } from "path";
import { getLogger } from "../core/logger.js";
import { dataFreshness, updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";
import { packageVersion } from "../core/version.js";

const logger = getLogger();

export interface WikiPage {
  title: string;
  content: string;
  lastModified: string;
  url: string;
}

export interface SyncResult {
  source: string;
  success: boolean;
  pagesIndexed: number;
  tookMs: number;
  error?: string;
}

export class WikiSync {
  private wikiUrl: string;
  private cacheDir: string;
  private pages: string[];

  constructor(wikiUrl: string, cacheDir: string, pages: string[] = []) {
    this.wikiUrl = wikiUrl;
    this.cacheDir = join(cacheDir, "wiki");
    this.pages = pages;
  }

  async syncAll(): Promise<SyncResult> {
    return withSpan("updater.wiki-sync", async (_span) => {
      const startTime = Date.now();

      try {
        logger.info({ wiki: this.wikiUrl }, "Syncing NixOS wiki");

        await mkdir(this.cacheDir, { recursive: true });

        // Default important pages to sync
        const defaultPages = [
          "Flakes",
          "NixOS",
          "Home_Manager",
          "Devenv",
          "Nix_language",
          "Nixpkgs",
          "Installation",
          "Configuration",
        ];

        const pagesToSync = this.pages.length > 0 ? this.pages : defaultPages;
        let pagesIndexed = 0;

        for (const pageTitle of pagesToSync) {
          try {
            const page = await this.fetchPage(pageTitle);
            if (page) {
              const cacheFile = join(this.cacheDir, `${pageTitle.replace(/\//g, "_")}.json`);
              await writeFile(cacheFile, JSON.stringify(page));
              pagesIndexed++;
            }
          } catch (error) {
            logger.warn({ page: pageTitle, error }, "Failed to sync wiki page");
          }
        }

        if (pagesIndexed === 0) {
          updaterRunsTotal.labels({ updater: "wiki-sync", status: "failure" }).inc();
          return {
            source: "nixos-wiki",
            success: false,
            pagesIndexed: 0,
            tookMs: Date.now() - startTime,
            error: "No wiki pages could be fetched",
          };
        }

        dataFreshness.labels({ source: "nixos-wiki" }).set(Date.now() / 1000);
        updaterRunsTotal.labels({ updater: "wiki-sync", status: "success" }).inc();

        logger.info({ pagesIndexed, totalPages: pagesToSync.length }, "Wiki sync completed");

        return {
          source: "nixos-wiki",
          success: true,
          pagesIndexed,
          tookMs: Date.now() - startTime,
        };
      } catch (error) {
        updaterRunsTotal.labels({ updater: "wiki-sync", status: "failure" }).inc();
        logger.error({ error }, "Wiki sync failed");
        return {
          source: "nixos-wiki",
          success: false,
          pagesIndexed: 0,
          tookMs: Date.now() - startTime,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  private async fetchPage(title: string): Promise<WikiPage | null> {
    try {
      const apiUrl = `${this.wikiUrl}/api.php?action=parse&page=${encodeURIComponent(title)}&prop=wikitext&format=json`;
      const response = await fetch(apiUrl, {
        headers: {
          "User-Agent": `nix-super-skill/${packageVersion()}`,
        },
      });

      if (!response.ok) {
        return null;
      }

      const data = await response.json() as { parse?: { wikitext?: { "*"?: string } } };
      const wikitext = data?.parse?.wikitext?.["*"];

      if (!wikitext) {
        return null;
      }

      return {
        title,
        content: wikitext,
        lastModified: new Date().toISOString(),
        url: `${this.wikiUrl}/index.php/${title}`,
      };
    } catch (error) {
      logger.warn({ page: title, error }, "Failed to fetch wiki page");
      return null;
    }
  }
}

// Default NixOS wiki URL
export const DEFAULT_WIKI_URL = "https://wiki.nixos.org/w";