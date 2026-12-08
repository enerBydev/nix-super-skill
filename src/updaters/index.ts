// Updater Registry - Orchestrates all auto-updaters

import { NixpkgsSync } from "./nixpkgs-sync.js";
import { DocsSync, DEFAULT_DOC_SOURCES } from "./docs-sync.js";
import { WikiSync, DEFAULT_WIKI_URL } from "./wiki-sync.js";
import { GitHubExamplesMiner } from "./github-examples.js";
import { EmbeddingRebuild } from "./embedding-rebuild.js";
import { SourceMiningConfig, SourceMiningUpdater } from "./source-mining.js";
import { join } from "path";
import { homedir } from "os";
import { scheduler } from "./scheduler.js";
import { KnowledgeGraph } from "../core/knowledge-graph.js";
import { getLogger } from "../core/logger.js";

const logger = getLogger();

export interface UpdaterConfig {
  nixpkgs: {
    channels: Array<{ name: string; url: string; branch: string }>;
    githubToken?: string;
  };
  docs: {
    sources: Array<{ name: string; url: string; type: string; updateInterval: string }>;
  };
  wiki: {
    url: string;
    pages: string[];
  };
  github: {
    token?: string;
  };
  cacheDir: string;
  embeddings: {
    batchSize: number;
  };
  mining?: SourceMiningConfig;
}

export class UpdaterRegistry {
  private config: UpdaterConfig;
  private knowledgeGraph: KnowledgeGraph;
  private nixpkgsSync: NixpkgsSync | null = null;
  private docsSync: DocsSync | null = null;
  private wikiSync: WikiSync | null = null;
  private githubMiner: GitHubExamplesMiner | null = null;
  private embeddingRebuild: EmbeddingRebuild | null = null;
  private sourceMining: SourceMiningUpdater | null = null;

  constructor(config: UpdaterConfig, knowledgeGraph: KnowledgeGraph) {
    this.config = config;
    this.knowledgeGraph = knowledgeGraph;
  }

  initialize(): void {
    // Initialize nixpkgs sync
    if (this.config.nixpkgs.channels.length > 0) {
      this.nixpkgsSync = new NixpkgsSync(
        this.config.nixpkgs.channels,
        this.config.cacheDir,
        this.config.nixpkgs.githubToken
      );

      scheduler.registerJob({
        name: "nixpkgs-sync",
        cronExpression: "0 3 * * *", // Daily at 3 AM
        run: async () => {
          const results = await this.nixpkgsSync!.syncAll();
          logger.info({ results }, "nixpkgs sync completed");
        },
      });
    }

    // Initialize docs sync
    if (this.config.docs.sources.length > 0) {
      this.docsSync = new DocsSync(
        this.config.docs.sources,
        this.config.cacheDir
      );

      scheduler.registerJob({
        name: "docs-sync",
        cronExpression: "0 4 * * 0", // Weekly on Sunday at 4 AM
        run: async () => {
          const results = await this.docsSync!.syncAll();
          logger.info({ results }, "docs sync completed");
        },
      });
    }

    // Initialize wiki sync
    this.wikiSync = new WikiSync(
      this.config.wiki.url,
      this.config.cacheDir,
      this.config.wiki.pages
    );

    scheduler.registerJob({
      name: "wiki-sync",
      cronExpression: "0 5 * * 0", // Weekly on Sunday at 5 AM
      run: async () => {
        const result = await this.wikiSync!.syncAll();
        logger.info({ result }, "wiki sync completed");
      },
    });

    // Initialize GitHub examples miner
    this.githubMiner = new GitHubExamplesMiner(
      this.config.cacheDir,
      this.config.github.token
    );

    scheduler.registerJob({
      name: "github-examples",
      cronExpression: "0 6 * * 0", // Weekly on Sunday at 6 AM
      run: async () => {
        const result = await this.githubMiner!.syncAll();
        logger.info({ result }, "GitHub examples mining completed");
      },
    });

    // Initialize embedding rebuild
    this.embeddingRebuild = new EmbeddingRebuild({
      knowledgeGraph: this.knowledgeGraph,
      cacheDir: this.config.cacheDir,
      batchSize: this.config.embeddings.batchSize,
    });

    scheduler.registerJob({
      name: "embedding-rebuild",
      cronExpression: "0 7 * * 0", // Weekly on Sunday at 7 AM
      run: async () => {
        await this.embeddingRebuild!.rebuildAll();
        logger.info("Embedding rebuild completed");
      },
    });

    // Initialize bounded nixpkgs/GitHub source miners when configured.
    if (this.config.mining) {
      this.sourceMining = new SourceMiningUpdater(this.config.mining);
      this.sourceMining.registerJobs(scheduler);
      logger.info({ jobs: this.sourceMining.jobNames() }, "Source mining updaters initialized");
    }

    logger.info("Updater registry initialized");
  }

  start(): void {
    scheduler.start();
    logger.info("Updater scheduler started");
  }

  stop(): void {
    scheduler.stop();
    logger.info("Updater scheduler stopped");
  }

  async runJobNow(name: string): Promise<void> {
    await scheduler.runJobNow(name);
  }

  async runAllNow(): Promise<void> {
    if (this.nixpkgsSync) {
      await this.nixpkgsSync.syncAll();
    }
    if (this.docsSync) {
      await this.docsSync.syncAll();
    }
    if (this.wikiSync) {
      await this.wikiSync.syncAll();
    }
    if (this.githubMiner) {
      await this.githubMiner.syncAll();
    }
    if (this.sourceMining) {
      for (const name of this.sourceMining.jobNames()) {
        await scheduler.runJobNow(name);
      }
    }
    if (this.embeddingRebuild) {
      await this.embeddingRebuild.rebuildAll();
    }
  }

  getStatus(): Record<string, any> {
    const status: Record<string, any> = {};
    for (const job of scheduler.getAllJobStatuses()) {
      status[job.name] = {
        lastRun: job.lastRun,
        runCount: job.runCount,
        errorCount: job.errorCount,
        lastError: job.lastError,
      };
    }
    return status;
  }
}

// Default configuration
export const DEFAULT_UPDATER_CONFIG: UpdaterConfig = {
  nixpkgs: {
    channels: [
      { name: "nixos-unstable", url: "github:NixOS/nixpkgs", branch: "nixos-unstable" },
      { name: "nixos-24.11", url: "github:NixOS/nixpkgs", branch: "nixos-24.11" },
    ],
  },
  docs: {
    sources: DEFAULT_DOC_SOURCES,
  },
  wiki: {
    url: DEFAULT_WIKI_URL,
    pages: [],
  },
  github: {
    token: undefined,
  },
  cacheDir: join(homedir(), ".cache", "nix-super-skill"),
  embeddings: {
    batchSize: 32,
  },
};