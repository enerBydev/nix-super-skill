#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createOpenCodeSkill } from "./integrations/opencode/index.js";
import { GenericMCPServer } from "./integrations/generic/mcp-server.js";
import { RestAPI } from "./integrations/generic/rest-api.js";
import { loadConfig, FullConfig } from "./core/config.js";
import { NixExecutor } from "./core/nix-executor.js";
import { KnowledgeGraph } from "./core/knowledge-graph.js";
import { VectorStore } from "./core/vector-store.js";
import { GraphDB } from "./core/graph-db.js";
import { UpdaterConfig, UpdaterRegistry } from "./updaters/index.js";
import { DEFAULT_DOC_SOURCES } from "./updaters/docs-sync.js";
import { DEFAULT_WIKI_URL } from "./updaters/wiki-sync.js";
import { scheduler } from "./updaters/scheduler.js";
import { SourceMiningConfig } from "./updaters/source-mining.js";
import {
  InstallOptions,
  defaultInstallOptions,
  formatReport,
  isTransientInstallPath,
  parseInstallArgs,
  runInstall,
} from "./install/installer.js";

function printUsage(): void {
  console.log(`Usage: nix-super-skill <command> [options]

Commands:
  mcp                         Start the MCP server over stdio
  rest [--port N] [--host H]  Start the REST API (defaults: port 3000, host 127.0.0.1)
  update [--list] [--job N]   Start the updater scheduler, list jobs, or run one job now
  install [options]           Install the skill and register the MCP server for a host
  help                        Show this help

install options:
  --host opencode|claude|codex  Target host (default: opencode)
  --global | --project         Install scope (default: --global)
  --dry-run                    Print planned changes without writing
  --force                      Overwrite skill files that differ

Non-loopback REST hosts require NIX_SUPER_SKILL_AUTH_TOKEN.
NIX_SUPER_SKILL_REST_ACCESS may be read-only, read-write, or admin.
Updater mining is configured under updater.mining in the YAML config.`);
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function buildUpdaterConfig(config: FullConfig): UpdaterConfig {
  const githubToken = config.updater.githubToken;
  const cacheDir = config.knowledgeGraph.dataDir;
  const executor = new NixExecutor({
    ...config.nix,
    nixpkgsPath: config.nix.nixpkgsPath ?? "",
  });
  const miningConfig = config.updater.mining;

  let mining: SourceMiningConfig | undefined;
  if (miningConfig) {
    const nixpkgs = miningConfig.nixpkgs;
    mining = {
      cacheDir,
      nixpkgs: nixpkgs
        ? {
            channel: nixpkgs.channel,
            revision: nixpkgs.revision,
            maxPackages: nixpkgs.maxPackages,
            cronExpression: nixpkgs.cronExpression,
            search: async () => {
              const result = await executor.search({
                query: nixpkgs.query,
                limit: nixpkgs.limit,
                type: "packages",
              });
              return {
                success: result.success,
                data: result.data as Record<string, unknown> | undefined,
                error: result.error,
              };
            },
          }
        : undefined,
      github: miningConfig.github
        ? {
            repositories: miningConfig.github.repositories,
            githubToken,
            apiBaseUrl: miningConfig.github.apiBaseUrl,
            maxFilesPerRepository: miningConfig.github.maxFilesPerRepository,
            maxBytesPerFile: miningConfig.github.maxBytesPerFile,
            timeoutMs: miningConfig.github.timeoutMs,
            cronExpression: miningConfig.github.cronExpression,
          }
        : undefined,
    };
  }

  return {
    cacheDir,
    docs: { sources: DEFAULT_DOC_SOURCES },
    wiki: { url: DEFAULT_WIKI_URL, pages: [] },
    embeddings: { batchSize: 32 },
    mining,
  };
}

function waitForShutdown(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      resolve();
    };
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
}

// In stdio mode the client can close the pipe at any time. Without these
// guards Node turns that into an unhandled EPIPE with a stack trace.
function installStdioGuards(): void {
  const ignoreBrokenPipe = (error: NodeJS.ErrnoException): void => {
    if (error.code === "EPIPE" || error.code === "ERR_STREAM_DESTROYED") return;
    process.stderr.write(`stdio transport error: ${error.message}\n`);
    process.exitCode = 1;
  };
  process.stdout.on("error", ignoreBrokenPipe);
  process.stderr.on("error", () => {});
}

async function runUpdateCommand(args: string[]): Promise<void> {
  const list = args.includes("--list");
  const job = readOption(args, "--job");
  if (args.includes("--job") && !job) throw new Error("--job requires a value");
  if (list && job) throw new Error("--list cannot be combined with --job");

  const config = loadConfig();
  const cacheDir = config.knowledgeGraph.dataDir;
  const vectorStore = new VectorStore({ dataDir: cacheDir, dimension: 768, minScore: config.knowledgeGraph.minScore, backend: config.knowledgeGraph.vectorBackend });
  const graphDb = new GraphDB({ dataDir: cacheDir });
  const knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: config.knowledgeGraph.chunkSize,
    chunkOverlap: config.knowledgeGraph.chunkOverlap,
    batchSize: 32,
  }, {
    topK: config.knowledgeGraph.topK,
    graphDepth: config.knowledgeGraph.graphDepth,
  });
  const registry = new UpdaterRegistry(buildUpdaterConfig(config), knowledgeGraph);

  try {
    registry.initialize();
    if (list) {
      for (const status of scheduler.getAllJobStatuses()) {
        console.log(`${status.name}\t${status.cronExpression}`);
      }
      return;
    }
    if (job) {
      await registry.runJobNow(job);
      return;
    }
    registry.start();
    await waitForShutdown();
  } finally {
    registry.stop();
    vectorStore.close();
    graphDb.close();
  }
}

export async function runInstallCommand(
  args: string[],
  overrides: Partial<Pick<InstallOptions, "home" | "cwd" | "cliPath" | "execPath">> = {}
): Promise<void> {
  const parsed = parseInstallArgs(args);
  const entry = process.argv[1];
  let cliPath = fileURLToPath(import.meta.url);
  if (entry) {
    try {
      cliPath = realpathSync(entry);
    } catch {
      // Keep the module path when argv[1] is not a real file.
    }
  }
  const options = { ...defaultInstallOptions(parsed, cliPath), ...overrides };
  if (isTransientInstallPath(options.cliPath)) {
    console.error(
      "warning: " + options.cliPath + " is inside an npx/bunx cache, which may be removed.\n" +
        "The host would then point at a deleted file. For a durable install run:\n" +
        "  npm install -g nix-super-skill && nix-super-skill install"
    );
  }
  const report = await runInstall(options);
  console.log(formatReport(report));
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const [command, ...args] = argv;

  if (!command || command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return;
  }

  if (command === "update") {
    await runUpdateCommand(args);
    return;
  }

  if (command === "install") {
    await runInstallCommand(args);
    return;
  }

  if (command !== "mcp" && command !== "rest") {
    console.error(`Unknown command: ${command}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const skill = await createOpenCodeSkill();
  const shutdown = async (): Promise<void> => {
    await skill.shutdown();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  if (command === "mcp") {
    installStdioGuards();
    const server = new GenericMCPServer(skill.tools, { transport: "stdio" });
    await server.connectStdio();
    return;
  }

  const portValue = readOption(args, "--port") ?? "3000";
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portValue}`);
  }

  const host = readOption(args, "--host") ?? "127.0.0.1";
  const toolAccess = process.env["NIX_SUPER_SKILL_REST_ACCESS"] ?? "read-write";
  if (!["read-only", "read-write", "admin"].includes(toolAccess)) {
    throw new Error(`Invalid NIX_SUPER_SKILL_REST_ACCESS: ${toolAccess}`);
  }
  const server = new RestAPI(skill.tools, {
    port,
    host,
    authToken: process.env["NIX_SUPER_SKILL_AUTH_TOKEN"],
    healthCheck: skill.healthCheck,
    toolAccess: toolAccess as "read-only" | "read-write" | "admin",
  });
  const address = await server.start();
  console.log(`REST API listening on ${address}`);
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
