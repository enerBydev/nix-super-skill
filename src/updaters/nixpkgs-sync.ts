// nixpkgs Channel Auto-Sync

import { execFile } from "child_process";
import { promisify } from "util";
import { mkdir, readFile, stat } from "fs/promises";
import { join } from "path";
import { getLogger } from "../core/logger.js";
import { dataFreshness, updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";

const logger = getLogger();
const execFileAsync = promisify(execFile);

export function parseGitHubRepo(url: string): { owner: string; repo: string } {
  const normalized = url.replace(/^github:/, "").replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  const [owner, repo, ...rest] = normalized.split("/");
  if (!owner || !repo || rest.length > 0) {
    throw new Error(`Unsupported GitHub repository URL: ${url}`);
  }
  return { owner, repo };
}

export interface NixpkgsChannelConfig {
  name: string;
  url: string;
  branch: string;
}

export interface SyncResult {
  channel: string;
  success: boolean;
  commit?: string;
  previousCommit?: string;
  packagesAdded?: number;
  packagesRemoved?: number;
  tookMs: number;
  error?: string;
}

export class NixpkgsSync {
  private channels: NixpkgsChannelConfig[];
  private cacheDir: string;
  private githubToken?: string;

  constructor(
    channels: NixpkgsChannelConfig[],
    cacheDir: string,
    githubToken?: string
  ) {
    this.channels = channels;
    this.cacheDir = join(cacheDir, "nixpkgs");
    this.githubToken = githubToken;
  }

  async syncAll(): Promise<SyncResult[]> {
    const results: SyncResult[] = [];

    for (const channel of this.channels) {
      const result = await this.syncChannel(channel);
      results.push(result);

      if (result.success) {
        dataFreshness
          .labels({ source: channel.name })
          .set(Date.now() / 1000 - 86400);
        updaterRunsTotal.labels({ updater: "nixpkgs-sync", status: "success" }).inc();
      } else {
        updaterRunsTotal.labels({ updater: "nixpkgs-sync", status: "failure" }).inc();
      }
    }

    return results;
  }

  private async syncChannel(channel: NixpkgsChannelConfig): Promise<SyncResult> {
    return withSpan("updater.nixpkgs-sync", async (_span) => {
      const startTime = Date.now();

      try {
        logger.info({ channel: channel.name, url: channel.url }, "Syncing nixpkgs channel");

        await mkdir(this.cacheDir, { recursive: true });
        const channelDir = join(this.cacheDir, channel.name);
        await mkdir(channelDir, { recursive: true });

        let previousCommit: string | undefined;

        // Check if we have a previous checkout
        const lockFile = join(channelDir, "flake.lock");
        try {
          const lockContent = await readFile(lockFile, "utf-8");
          const lock = JSON.parse(lockContent) as { nodes?: { nixpkgs?: { locked?: { rev?: string } } } };
          previousCommit = lock.nodes?.nixpkgs?.locked?.rev;
        } catch {
          // No previous lock file
        }

        // Fetch latest commit from GitHub
        const latestCommit = await this.fetchLatestCommit(channel);

        // Check if already up to date
        if (previousCommit === latestCommit) {
          logger.info({ channel: channel.name, commit: latestCommit }, "Channel already up to date");
          return {
            channel: channel.name,
            success: true,
            commit: latestCommit,
            previousCommit,
            tookMs: Date.now() - startTime,
          };
        }

        // Clone or pull the channel
        await this.ensureChannelCheckedOut(channelDir, latestCommit);

        // Index new packages
        const indexResult = await this.indexChannelPackages(channelDir);

        logger.info({
          channel: channel.name,
          previousCommit,
          latestCommit,
          packagesAdded: indexResult.packagesAdded,
          packagesRemoved: indexResult.packagesRemoved,
        }, "Channel sync completed");

        return {
          channel: channel.name,
          success: true,
          commit: latestCommit,
          previousCommit,
          packagesAdded: indexResult.packagesAdded,
          packagesRemoved: indexResult.packagesRemoved,
          tookMs: Date.now() - startTime,
        };
      } catch (error) {
        logger.error({ channel: channel.name, error }, "Channel sync failed");
        return {
          channel: channel.name,
          success: false,
          tookMs: Date.now() - startTime,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  private async fetchLatestCommit(channel: NixpkgsChannelConfig): Promise<string> {
    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github.v3+json",
      };
      if (this.githubToken) {
        headers["Authorization"] = `token ${this.githubToken}`;
      }

      const { owner, repo } = parseGitHubRepo(channel.url);
      const response = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/commits/${channel.branch}`,
        { headers }
      );

      if (!response.ok) {
        throw new Error(`GitHub API returned ${response.status}`);
      }

      const data = await response.json() as { sha: string };
      return data.sha;
    } catch (error) {
      logger.error({ channel: channel.name, error }, "Failed to fetch latest commit");
      throw error;
    }
  }

  private async ensureChannelCheckedOut(dir: string, commit: string): Promise<void> {
    const gitDir = join(dir, ".git");

    try {
      await stat(gitDir);
      // Already cloned, fetch and checkout
      await execFileAsync("git", ["fetch", "origin"], { cwd: dir, maxBuffer: 10 * 1024 * 1024 });
      await execFileAsync("git", ["checkout", commit], { cwd: dir });
    } catch {
      // Not cloned yet - this would need the URL, but we don't have it here
      // In production, pass the URL as a parameter
      logger.warn({ dir }, "Channel directory exists but no git repo found");
    }
  }

  private async indexChannelPackages(
    _dir: string
  ): Promise<{ packagesAdded: number; packagesRemoved: number }> {
    throw new Error("Nixpkgs package indexing is not implemented; no index was changed");
  }
}