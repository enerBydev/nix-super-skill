import { extname, join } from "node:path";
import { validateSourceFile, validateSourcePath, validateSourceUrl } from "./allowlist.js";
import { createDocument } from "./content.js";
import { applySourceSync, diffSourceSync, loadSourceSync, saveSourceSync } from "./source-sync.js";
import { writeJsonAtomic } from "./storage.js";
import { IncomingSyncItem } from "./types.js";

export interface GitHubRepositorySource {
  owner: string;
  repo: string;
  ref?: string;
  paths: string[];
  /**
   * Package names these mined files are examples of, when the operator knows
   * them. They become explicit EXAMPLE_OF links; nothing is inferred from text.
   */
  packages?: string[];
}

export interface GitHubSourceConfig {
  repositories: GitHubRepositorySource[];
  cacheDir: string;
  githubToken?: string;
  apiBaseUrl?: string;
  maxFilesPerRepository?: number;
  maxBytesPerFile?: number;
  timeoutMs?: number;
  now?: () => Date;
}

export interface GitHubSourceResult {
  source: string;
  success: boolean;
  partial: boolean;
  documentsIndexed: number;
  documentsUnchanged: number;
  documentsRemoved: number;
  skipped: number;
  errors: string[];
  tookMs: number;
}

interface GitHubCommit {
  sha: string;
}

interface GitHubContent {
  type: string;
  path: string;
  sha: string;
  size: number;
  encoding?: string;
  content?: string;
}

function mimeType(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".md":
    case ".mdx":
      return "text/markdown";
    case ".nix":
      return "text/x-nix";
    case ".json":
      return "application/json";
    case ".yaml":
    case ".yml":
      return "application/yaml";
    case ".toml":
      return "application/toml";
    default:
      return "text/plain";
  }
}

export class GitHubSourceMiner {
  private config: Required<Pick<GitHubSourceConfig, "cacheDir" | "apiBaseUrl" | "maxFilesPerRepository" | "maxBytesPerFile" | "timeoutMs">> &
    Pick<GitHubSourceConfig, "githubToken" | "now"> & { repositories: GitHubRepositorySource[] };

  constructor(config: GitHubSourceConfig) {
    this.config = {
      repositories: config.repositories,
      cacheDir: config.cacheDir,
      githubToken: config.githubToken,
      apiBaseUrl: (config.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, ""),
      maxFilesPerRepository: config.maxFilesPerRepository ?? 100,
      maxBytesPerFile: config.maxBytesPerFile ?? 256 * 1024,
      timeoutMs: config.timeoutMs ?? 30_000,
      now: config.now,
    };
  }

  async syncAll(): Promise<GitHubSourceResult[]> {
    const results: GitHubSourceResult[] = [];
    for (const repository of this.config.repositories) {
      results.push(await this.syncRepository(repository));
    }
    return results;
  }

  private headers(): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      "User-Agent": "nix-super-skill",
      ...(this.config.githubToken ? { Authorization: `Bearer ${this.config.githubToken}` } : {}),
    };
  }

  private async fetchJson<T>(url: string): Promise<T> {
    const response = await fetch(url, {
      headers: this.headers(),
      signal: AbortSignal.timeout(this.config.timeoutMs),
    });
    if (!response.ok) throw new Error(`GitHub API ${response.status} for ${url}`);
    return (await response.json()) as T;
  }

  private async syncRepository(repository: GitHubRepositorySource): Promise<GitHubSourceResult> {
    const start = Date.now();
    const source = `github:${repository.owner}/${repository.repo}`;
    const statePath = join(this.config.cacheDir, "github", repository.owner, repository.repo, "source-sync.json");
    const errors: string[] = [];
    let skipped = 0;
    let documentsIndexed = 0;
    let documentsUnchanged = 0;
    let documentsRemoved = 0;

    try {
      const previous = await loadSourceSync(statePath);
      const ref = repository.ref ?? "main";
      const commit = await this.fetchJson<GitHubCommit>(
        `${this.config.apiBaseUrl}/repos/${repository.owner}/${repository.repo}/commits/${encodeURIComponent(ref)}`
      );
      const revision = commit.sha;
      const incoming: IncomingSyncItem[] = [];
      let enumerationComplete = true;
      const paths = repository.paths.slice(0, this.config.maxFilesPerRepository);
      if (paths.length < repository.paths.length) {
        enumerationComplete = false;
        errors.push(
          `enumeration truncated: ${repository.paths.length} paths configured, limit is ${this.config.maxFilesPerRepository}`
        );
      }

      for (const path of paths) {
        const earlyErrors = validateSourcePath(path, 0, this.config.maxBytesPerFile);
        if (earlyErrors.length > 0) {
          enumerationComplete = false;
          skipped += 1;
          errors.push(...earlyErrors.map((error) => `${path}: ${error}`));
          continue;
        }

        const url = `${this.config.apiBaseUrl}/repos/${repository.owner}/${repository.repo}/contents/${path}?ref=${revision}`;
        let file: GitHubContent;
        try {
          file = await this.fetchJson<GitHubContent>(url);
        } catch (error) {
          enumerationComplete = false;
          errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }

        if (file.type !== "file" || file.encoding !== "base64" || file.content === undefined) {
          enumerationComplete = false;
          skipped += 1;
          errors.push(`${path}: not a base64 text file`);
          continue;
        }

        const content = Buffer.from(file.content, "base64").toString("utf8");
        const sourceUrl = `https://github.com/${repository.owner}/${repository.repo}/blob/${revision}/${path}`;
        const validation = [
          ...validateSourceUrl(sourceUrl),
          ...validateSourceFile({ path: file.path, size: file.size, content, maxBytes: this.config.maxBytesPerFile }),
        ];
        if (validation.length > 0) {
          enumerationComplete = false;
          skipped += 1;
          errors.push(...validation.map((error) => `${path}: ${error}`));
          continue;
        }

        const packages = [...new Set(repository.packages ?? [])].filter(Boolean);
        const document = createDocument({
          title: `${repository.owner}/${repository.repo}:${path}`,
          content,
          mimeType: mimeType(path),
          provenance: {
            sourceType: "github",
            sourceUrl,
            sourceIdentity: `github:${repository.owner}/${repository.repo}/${path}`,
            path,
            revision,
            fetchedAt: (this.config.now?.() ?? new Date()).toISOString(),
          },
          ...(packages.length > 0 ? { metadata: { packages } } : {}),
          maxChars: 2000,
          overlap: 100,
        });
        await writeJsonAtomic(
          join(this.config.cacheDir, "github", repository.owner, repository.repo, "documents", `${document.id}.json`),
          document
        );
        incoming.push({ id: document.id, contentHash: document.contentHash, revision });
      }

      const diff = diffSourceSync(previous, incoming);
      documentsIndexed = diff.added.length + diff.updated.length;
      documentsUnchanged = diff.unchanged.length;
      documentsRemoved = enumerationComplete ? diff.removed.length : 0;
      const state = applySourceSync(previous, incoming, {
        source,
        revision,
        now: (this.config.now?.() ?? new Date()).toISOString(),
        allowRemovals: enumerationComplete,
      });
      await saveSourceSync(statePath, state);

      return {
        source,
        success: incoming.length > 0,
        partial: !enumerationComplete,
        documentsIndexed,
        documentsUnchanged,
        documentsRemoved,
        skipped,
        errors,
        tookMs: Date.now() - start,
      };
    } catch (error) {
      return {
        source,
        success: false,
        partial: false,
        documentsIndexed: 0,
        documentsUnchanged: 0,
        documentsRemoved: 0,
        skipped,
        errors: [...errors, error instanceof Error ? error.message : String(error)],
        tookMs: Date.now() - start,
      };
    }
  }
}
