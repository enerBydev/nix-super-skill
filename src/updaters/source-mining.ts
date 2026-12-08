// Source Mining Updater - schedules the bounded nixpkgs/GitHub source miners

import { getLogger } from "../core/logger.js";
import { updaterRunsTotal } from "../core/metrics.js";
import { GitHubRepositorySource, GitHubSourceMiner } from "../mining/github-source.js";
import { NixpkgsSourceConfig, NixpkgsSourceMiner } from "../mining/nixpkgs-source.js";
import { scheduler, UpdaterScheduler } from "./scheduler.js";

const logger = getLogger();

export const NIXPKGS_MINING_JOB = "nixpkgs-mining";
export const GITHUB_MINING_JOB = "github-mining";
export const DEFAULT_NIXPKGS_MINING_CRON = "0 1 * * *";
export const DEFAULT_GITHUB_MINING_CRON = "0 2 * * *";

export interface MiningJobOptions {
  cronExpression?: string;
  maxRetries?: number;
  retryBackoffMs?: number;
}

export interface NixpkgsMiningConfig extends MiningJobOptions {
  channel: string;
  revision: string;
  search: NixpkgsSourceConfig["search"];
  maxPackages?: number;
}

export interface GitHubMiningConfig extends MiningJobOptions {
  repositories: GitHubRepositorySource[];
  githubToken?: string;
  apiBaseUrl?: string;
  maxFilesPerRepository?: number;
  maxBytesPerFile?: number;
  timeoutMs?: number;
}

export interface SourceMiningConfig {
  cacheDir: string;
  nixpkgs?: NixpkgsMiningConfig;
  github?: GitHubMiningConfig;
  now?: () => Date;
}

export class SourceMiningUpdater {
  private config: SourceMiningConfig;
  private nixpkgsMiner: NixpkgsSourceMiner | null;
  private githubMiner: GitHubSourceMiner | null;

  constructor(config: SourceMiningConfig) {
    this.config = config;
    this.nixpkgsMiner = config.nixpkgs
      ? new NixpkgsSourceMiner({
          channel: config.nixpkgs.channel,
          revision: config.nixpkgs.revision,
          cacheDir: config.cacheDir,
          search: config.nixpkgs.search,
          maxPackages: config.nixpkgs.maxPackages,
          now: config.now,
        })
      : null;
    this.githubMiner = config.github && config.github.repositories.length > 0
      ? new GitHubSourceMiner({
          repositories: config.github.repositories,
          cacheDir: config.cacheDir,
          githubToken: config.github.githubToken,
          apiBaseUrl: config.github.apiBaseUrl,
          maxFilesPerRepository: config.github.maxFilesPerRepository,
          maxBytesPerFile: config.github.maxBytesPerFile,
          timeoutMs: config.github.timeoutMs,
          now: config.now,
        })
      : null;
  }

  jobNames(): string[] {
    return [
      ...(this.nixpkgsMiner ? [NIXPKGS_MINING_JOB] : []),
      ...(this.githubMiner ? [GITHUB_MINING_JOB] : []),
    ];
  }

  registerJobs(target: UpdaterScheduler = scheduler): void {
    if (this.nixpkgsMiner) {
      const nixpkgs = this.config.nixpkgs!;
      target.registerJob({
        name: NIXPKGS_MINING_JOB,
        cronExpression: nixpkgs.cronExpression ?? DEFAULT_NIXPKGS_MINING_CRON,
        maxRetries: nixpkgs.maxRetries ?? 2,
        retryBackoffMs: nixpkgs.retryBackoffMs ?? 30_000,
        run: async () => this.runNixpkgsMining(),
      });
    }
    if (this.githubMiner) {
      const github = this.config.github!;
      target.registerJob({
        name: GITHUB_MINING_JOB,
        cronExpression: github.cronExpression ?? DEFAULT_GITHUB_MINING_CRON,
        maxRetries: github.maxRetries ?? 2,
        retryBackoffMs: github.retryBackoffMs ?? 30_000,
        run: async () => this.runGitHubMining(),
      });
    }
  }

  private async runNixpkgsMining(): Promise<void> {
    await this.runMining(NIXPKGS_MINING_JOB, async () => {
      const results = await this.nixpkgsMiner!.syncAll();
      const failures = results.filter((result) => !result.success);
      return {
        errors: results.filter((result) => !result.success || result.partial).flatMap((result) => result.errors),
        summary: results.map((result) => ({
          source: result.source,
          success: result.success,
          partial: result.partial,
          indexed: result.packagesIndexed,
          unchanged: result.packagesUnchanged,
          removed: result.packagesRemoved,
          skipped: result.skipped,
        })),
        failed: failures.length > 0,
      };
    });
  }

  private async runGitHubMining(): Promise<void> {
    await this.runMining(GITHUB_MINING_JOB, async () => {
      const results = await this.githubMiner!.syncAll();
      const failures = results.filter((result) => !result.success);
      return {
        errors: results.filter((result) => !result.success || result.partial).flatMap((result) => result.errors),
        summary: results.map((result) => ({
          source: result.source,
          success: result.success,
          partial: result.partial,
          indexed: result.documentsIndexed,
          unchanged: result.documentsUnchanged,
          removed: result.documentsRemoved,
          skipped: result.skipped,
        })),
        failed: results.length === 0 || failures.length > 0,
      };
    });
  }

  private async runMining(
    updater: string,
    execute: () => Promise<{ errors: string[]; summary: unknown[]; failed: boolean }>
  ): Promise<void> {
    try {
      const result = await execute();
      logger.info({ updater, summary: result.summary }, "Source mining completed");
      if (result.failed) {
        throw new Error(`${updater} failed: ${result.errors.join("; ") || "no source items were indexed"}`);
      }
      if (result.errors.length > 0) {
        logger.warn({ updater, errors: result.errors }, "Source mining completed with partial errors");
      }
      updaterRunsTotal.labels({ updater, status: "success" }).inc();
    } catch (error) {
      updaterRunsTotal.labels({ updater, status: "failure" }).inc();
      logger.error({ updater, error: error instanceof Error ? error.message : String(error) }, "Source mining failed");
      throw error;
    }
  }
}
