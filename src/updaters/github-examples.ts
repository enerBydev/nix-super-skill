// GitHub Examples Miner - Mines GitHub for flake/devenv patterns

import { getLogger } from "../core/logger.js";
import { updaterRunsTotal } from "../core/metrics.js";
import { withSpan } from "../core/tracing.js";

const logger = getLogger();

export interface GitHubExample {
  id: string;
  name: string;
  description: string;
  repo_url: string;
  stars: number;
  language: string;
  framework?: string;
  code: string;
  packages: string[];
}

export interface SearchQuery {
  query: string;
  language?: string;
  limit?: number;
}

export interface SyncResult {
  source: string;
  success: boolean;
  examplesFound: number;
  tookMs: number;
  error?: string;
}

export class GitHubExamplesMiner {
  private githubToken?: string;

  constructor(_cacheDir: string, githubToken?: string) {
    this.githubToken = githubToken;
  }

  async syncAll(): Promise<SyncResult> {
    return withSpan("updater.github-examples", async (_span) => {
      const startTime = Date.now();

      try {
        logger.info("Mining GitHub for Nix examples");

        // Search for popular flake templates
        const searches: SearchQuery[] = [
          { query: "nix flake template", language: "Nix", limit: 20 },
          { query: "devenv.yaml", language: "YAML", limit: 20 },
          { query: "flake.nix devenv", language: "Nix", limit: 20 },
          { query: "nixos-config", language: "Nix", limit: 20 },
        ];

        let totalFound = 0;

        for (const search of searches) {
          try {
            const examples = await this.searchExamples(search);
            totalFound += examples.length;
            logger.info({
              query: search.query,
              found: examples.length,
            }, "GitHub search completed");

            // Store examples (would index into knowledge graph)
            for (const example of examples) {
              await this.storeExample(example);
            }
          } catch (error) {
            logger.warn({ query: search.query, error }, "GitHub search failed");
          }
        }

        updaterRunsTotal.labels({ updater: "github-examples", status: "failure" }).inc();

        return {
          source: "github",
          success: false,
          examplesFound: totalFound,
          tookMs: Date.now() - startTime,
          error: "GitHub example extraction and persistence are not implemented; repositories were discovered but no examples were indexed",
        };
      } catch (error) {
        updaterRunsTotal.labels({ updater: "github-examples", status: "failure" }).inc();
        logger.error({ error }, "GitHub examples mining failed");
        return {
          source: "github",
          success: false,
          examplesFound: 0,
          tookMs: Date.now() - startTime,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    });
  }

  private async searchExamples(search: SearchQuery): Promise<GitHubExample[]> {
    try {
      const headers: Record<string, string> = {
        Accept: "application/vnd.github.v3+json",
      };
      if (this.githubToken) {
        headers["Authorization"] = `token ${this.githubToken}`;
      }

      const response = await fetch(
        `https://api.github.com/search/repositories?q=${encodeURIComponent(search.query)}&sort=stars&order=desc&per_page=${search.limit ?? 10}`,
        { headers }
      );

      if (!response.ok) {
        logger.warn({ status: response.status }, "GitHub search API error");
        return [];
      }

      const data = await response.json() as { items?: unknown[] };
      const items = data.items ?? [];

      const examples: GitHubExample[] = [];

      for (const item of items as Array<{
        id: number;
        name: string;
        description?: string;
        html_url: string;
        stargazers_count: number;
        language?: string;
      }>) {
        examples.push({
          id: item.id.toString(),
          name: item.name,
          description: item.description ?? "",
          repo_url: item.html_url,
          stars: item.stargazers_count,
          language: item.language ?? "Nix",
          code: "", // Would fetch file contents separately
          packages: this.extractPackagesFromDescription(item.description ?? ""),
        });
      }

      return examples;
    } catch (error) {
      logger.error({ search, error }, "GitHub search failed");
      return [];
    }
  }

  private extractPackagesFromDescription(description: string): string[] {
    // Simple heuristic to extract package names from descriptions
    const packages: string[] = [];
    const commonPackages = [
      "postgresql", "redis", "nginx", "mysql", "mongodb",
      "elasticsearch", "rabbitmq", "git", "docker",
      "rust", "python", "nodejs", "go", "haskell",
    ];

    const lowerDesc = description.toLowerCase();
    for (const pkg of commonPackages) {
      if (lowerDesc.includes(pkg)) {
        packages.push(pkg);
      }
    }

    return packages;
  }

  private async storeExample(example: GitHubExample): Promise<void> {
    // Would store in knowledge graph - placeholder for now
    logger.debug({ example: example.name }, "Storing GitHub example");
  }
}