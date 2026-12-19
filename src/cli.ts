#!/usr/bin/env node

import type { EventEmitter } from "node:events";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { packageVersion } from "./core/version.js";
import {
  InstallOptions,
  defaultInstallOptions,
  formatReport,
  isTransientInstallPath,
  parseInstallArgs,
  runInstall,
} from "./install/installer.js";
// Command-only modules are imported inside their command so the MCP startup
// path loads only the MCP server and the lazy skill wrapper (see #184).
import type { FullConfig } from "./core/config.js";
import type { UpdaterConfig } from "./updaters/index.js";
import type { SourceMiningConfig } from "./updaters/source-mining.js";

function printUsage(): void {
  console.log(`Usage: nix-super-skill <command> [options]

Commands:
  mcp                         Start the MCP server over stdio
  rest [--port N] [--host H]  Start the REST API (defaults: port 3000, host 127.0.0.1)
  update [--list] [--job N]   Start the updater scheduler, list jobs, or run one job now
  install [options]           Install the skill and register the MCP server for a host
  claude-hook [--always]      Claude Code UserPromptSubmit hook adapter (reads JSON on stdin)
  knowledge [--status] [--force]
                              (Re)build the local knowledge index from packaged knowledge
  help                        Show this help

install options:
  --host opencode|claude|codex|gemini
                               Target host (default: opencode)
  --global | --project         Install scope (default: --global)
  --dry-run                    Print planned changes without writing
  --force                      Overwrite skill files that differ
  --no-plugin                  Skip OpenCode activation plugin registration (MCP is still registered)
  --claude-hook                Register the Claude Code UserPromptSubmit hook (requires --host claude)

The claude-hook adapter stays silent unless the prompt looks Nix-related.
Precedence: --always (CLI) wins, then NIX_SUPER_SKILL_CLAUDE_HOOK
(never = off, always = on), then Nix intent detection.

Non-loopback REST hosts require NIX_SUPER_SKILL_AUTH_TOKEN.
NIX_SUPER_SKILL_REST_ACCESS may be read-only, read-write, or admin.
Updater mining is configured under updater.mining in the YAML config.`);
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const STABLE_MCP_INSTALL = "npm install -g nix-super-skill && nix-super-skill install";

function resolveCliPath(): string {
  const entry = process.argv[1];
  let cliPath = fileURLToPath(import.meta.url);
  if (entry) {
    try {
      cliPath = realpathSync(entry);
    } catch {
      // Keep the module path when argv[1] is not a real file.
    }
  }
  return cliPath;
}

/**
 * Cold npx resolution - not the server - is what makes an MCP start slow, so a
 * process running from an npx cache gets an actionable warning on stderr.
 * stderr is never part of the stdio protocol channel.
 */
export function mcpLaunchHint(cliPath: string): string | undefined {
  if (!isTransientInstallPath(cliPath)) return undefined;
  return [
    `warning: this MCP server runs from an npx cache: ${cliPath}`,
    "Cold npx resolution can exceed a 60 s MCP client timeout even though the server starts quickly.",
    `For a stable install run: ${STABLE_MCP_INSTALL}`,
    `Or pin the version in the client configuration: npx -y nix-super-skill@${packageVersion()} mcp`,
  ].join("\n");
}

/**
 * Turns an MCP startup failure into what failed, where, and what to do.
 * Spawn errors (EACCES/ENOENT) are classified instead of being reported as a
 * lost connection that a retry cannot fix.
 *
 * In the original #189 scenario the host fails to exec the bin, so this
 * process never starts and cannot print anything. An in-process EACCES is a
 * different, reachable failure (unreadable config, unwritable data directory),
 * so the message never claims the CLI itself caused it; the CLI mode is
 * reported separately as a latent warning.
 */
export function describeMcpStartupFailure(error: unknown, cliPath: string): string {
  const failure = error as NodeJS.ErrnoException | undefined;
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof failure?.code === "string" ? failure.code : undefined;
  let mode: number | undefined;
  try {
    mode = statSync(cliPath).mode & 0o777;
  } catch {
    // The path may already be gone (a removed npx cache).
  }

  const lines = [
    `nix-super-skill MCP server failed to start: ${message}`,
    `  command: ${process.execPath} ${cliPath} mcp`,
    `  cli: ${cliPath}${mode === undefined ? "" : ` (mode ${mode.toString(8)})`}`,
  ];
  if (code === "EACCES" || /permission denied/i.test(message)) {
    lines.push("  cause: permission denied - a file or directory this process needs is not readable or writable.");
    lines.push("  fix: check the permissions of the configuration and data directory, or run as the user that owns them.");
  } else if (code === "ENOENT" || /ENOENT|no such file|not found/i.test(message)) {
    lines.push("  cause: a required file or binary is missing (the CLI, node, or a package dependency).");
  }
  if (mode !== undefined && (mode & 0o111) === 0) {
    // Latent #189 condition: this run used node, but a host that execs the
    // file directly (npx) would fail with EACCES before Node starts.
    lines.push(
      `  note: ${cliPath} has no executable bit (mode ${mode.toString(8)}); a host that execs it directly (npx) fails with EACCES.`
    );
    lines.push(`  fix: chmod +x ${cliPath} (or reinstall the package)`);
  }
  lines.push("  what to do:");
  lines.push(`    - reinstall: ${STABLE_MCP_INSTALL}`);
  if (isTransientInstallPath(cliPath)) {
    lines.push("    - this path is an npx cache; clear stale entries with: rm -rf ~/.npm/_npx");
  }
  lines.push("    - in a checkout, run npm ci and then node dist/cli.js mcp");
  return lines.join("\n");
}

/**
 * Closes the skill and returns the exit code for the process. A failed close is
 * reported with its cause instead of becoming an unhandled rejection while the
 * process exits.
 */
export async function shutdownSkill(skill: { shutdown: () => Promise<void> }): Promise<number> {
  try {
    await skill.shutdown();
    return 0;
  } catch (error) {
    console.error(
      `nix-super-skill shutdown failed: ${error instanceof Error ? error.message : String(error)}\n` +
        "  The MCP client may report a transport error. Check that the data directory is writable and that no other process holds its database lock, then retry."
    );
    return 1;
  }
}

async function buildUpdaterConfig(config: FullConfig): Promise<UpdaterConfig> {
  const [{ NixExecutor }, { DEFAULT_DOC_SOURCES }, { DEFAULT_WIKI_URL }] = await Promise.all([
    import("./core/nix-executor.js"),
    import("./updaters/docs-sync.js"),
    import("./updaters/wiki-sync.js"),
  ]);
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

  const [{ loadConfig }, { VectorStore }, { GraphDB }, { KnowledgeGraph }, { UpdaterRegistry }, { scheduler }] =
    await Promise.all([
      import("./core/config.js"),
      import("./core/vector-store.js"),
      import("./core/graph-db.js"),
      import("./core/knowledge-graph.js"),
      import("./updaters/index.js"),
      import("./updaters/scheduler.js"),
    ]);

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
  const registry = new UpdaterRegistry(await buildUpdaterConfig(config), knowledgeGraph);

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

async function readStdin(): Promise<string> {
  // An interactive terminal has no hook payload; do not hang waiting for one.
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer | string));
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Claude Code UserPromptSubmit hook adapter. Invalid or empty stdin, a
 * non-Nix prompt, or a disabled mode all exit 0 with no output; the adapter
 * only ever echoes JSON context and never executes the prompt.
 */
export async function runClaudeHookCommand(args: string[]): Promise<void> {
  const { claudeHookOutput } = await import("./integrations/claudecode/hook.js");
  let always = false;
  for (const arg of args) {
    if (arg === "--always") {
      always = true;
    } else {
      throw new Error("Unknown claude-hook option: " + arg);
    }
  }
  const output = claudeHookOutput(await readStdin(), { always });
  if (output) process.stdout.write(output + "\n");
}

export async function runInstallCommand(
  args: string[],
  overrides: Partial<Pick<InstallOptions, "home" | "cwd" | "cliPath" | "execPath">> = {}
): Promise<void> {
  const parsed = parseInstallArgs(args);
  const options = { ...defaultInstallOptions(parsed, resolveCliPath()), ...overrides };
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

/**
 * Explicit knowledge index path: bootstrap the packaged knowledge (idempotent)
 * and report the store counts before and after, so first use and refresh are
 * observable instead of implicit. --status only reports.
 */
function countIndexFile(file: string, sql: string): number | undefined {
  // Read-only: opening a missing file in read-only mode fails, so a status
  // check never creates empty databases as a side effect.
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare(sql).get() as { count?: number } | undefined;
      return row?.count ?? 0;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

function reportIndexStatus(dataDir: string): void {
  const vectorFile = join(dataDir, "vector-store.sqlite");
  const graphFile = join(dataDir, "graph.sqlite");
  const vectorItems = countIndexFile(vectorFile, "SELECT COUNT(*) AS count FROM items");
  const nodes = countIndexFile(graphFile, "SELECT COUNT(*) AS count FROM nodes");
  const edges = countIndexFile(graphFile, "SELECT COUNT(*) AS count FROM edges");
  console.log(
    `index: vector items ${vectorItems ?? "0 (no store)"}, graph nodes ${nodes ?? "0 (no store)"}, graph edges ${edges ?? 0}`
  );
  console.log(`data directory: ${dataDir}`);
}

async function runKnowledgeCommand(args: string[]): Promise<void> {
  const statusOnly = args.includes("--status");
  const force = args.includes("--force");
  const [{ loadConfig }, { VectorStore }, { GraphDB }, { KnowledgeGraph }, { KnowledgeBootstrap }] =
    await Promise.all([
      import("./core/config.js"),
      import("./core/vector-store.js"),
      import("./core/graph-db.js"),
      import("./core/knowledge-graph.js"),
      import("./core/knowledge-bootstrap.js"),
    ]);
  const config = loadConfig();
  const dataDir = config.knowledgeGraph.dataDir;
  if (statusOnly) {
    reportIndexStatus(dataDir);
    return;
  }
  const vectorStore = new VectorStore({
    dataDir,
    dimension: 768,
    minScore: config.knowledgeGraph.minScore,
    backend: config.knowledgeGraph.vectorBackend,
  });
  const graphDb = new GraphDB({ dataDir });
  const knowledgeGraph = new KnowledgeGraph(vectorStore, graphDb, {
    model: config.knowledgeGraph.embeddingsModel,
    chunkSize: config.knowledgeGraph.chunkSize,
    chunkOverlap: config.knowledgeGraph.chunkOverlap,
    batchSize: 32,
  }, {
    topK: config.knowledgeGraph.topK,
    graphDepth: config.knowledgeGraph.graphDepth,
  });

  try {
    const before = { vectorItems: await vectorStore.count(), graph: graphDb.getStats() };
    const report = (label: string, counts: { vectorItems: number; graph: { nodes: number; edges: number } }): void => {
      console.log(`${label}: vector items ${counts.vectorItems}, graph nodes ${counts.graph.nodes}, graph edges ${counts.graph.edges}`);
    };
    report("before", before);

    const bootstrap = new KnowledgeBootstrap(knowledgeGraph, {
      dataDir,
      model: config.knowledgeGraph.embeddingsModel,
      chunkSize: config.knowledgeGraph.chunkSize,
      chunkOverlap: config.knowledgeGraph.chunkOverlap,
    });
    const result = await bootstrap.ensure({ force });
    console.log(`bootstrap: ${result.status}${result.reason ? ` (${result.reason})` : ""}, ${result.documentsIndexed} documents, ${result.chunksIndexed} chunks in ${result.tookMs}ms`);
    report("after", { vectorItems: await vectorStore.count(), graph: graphDb.getStats() });
    console.log(`data directory: ${dataDir}`);
  } finally {
    vectorStore.close();
    graphDb.close();
  }
}

/**
 * Cheap observability init for the MCP path. The skill context is lazy, but
 * logging and tracing must be configured before the transport starts so
 * startup warnings (the missing pino-pretty notice, for example) still reach
 * stderr for a session that only performs the handshake.
 */
async function initObservability(): Promise<void> {
  const [{ loadConfig }, { initLogger }, { initTracing }] = await Promise.all([
    import("./core/config.js"),
    import("./core/logger.js"),
    import("./core/tracing.js"),
  ]);
  const config = loadConfig();
  initLogger(config.logging);
  initTracing();
}

/**
 * Installs SIGINT/SIGTERM handlers that run the graceful shutdown exactly
 * once. `on` (not `once`) is deliberate: a second signal during the shutdown
 * must not kill the process by its default action while the first one is
 * still closing stores. Every signal awaits the same shutdown and the process
 * exits with its code, so a rapid double SIGTERM still exits 0.
 *
 * `exit` and `signals` are injectable so this is tested without real signals.
 */
export function installShutdownHandlers(
  skill: { shutdown: () => Promise<void> },
  options: { exit?: (code: number) => void; signals?: EventEmitter } = {}
): void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const signals = options.signals ?? process;
  let shuttingDown: Promise<void> | undefined;
  const shutdown = (): void => {
    shuttingDown ??= (async () => {
      exit(await shutdownSkill(skill));
    })();
  };
  signals.on("SIGINT", shutdown);
  signals.on("SIGTERM", shutdown);
}

/**
 * MCP stdio server. Logging is initialized eagerly (it is cheap), then the
 * transport starts and answers `initialize`; the skill (knowledge stores,
 * pipelines, 32 tools) is built on the first tools/list or tools/call, so a
 * host health check never races the stores (#184). Shutdown closes only the
 * stores that were actually opened.
 */
async function runMcpCommand(): Promise<void> {
  const launchHint = mcpLaunchHint(resolveCliPath());
  if (launchHint) process.stderr.write(launchHint + "\n");

  await initObservability();
  const [{ GenericMCPServer }, { createLazyOpenCodeSkill }] = await Promise.all([
    import("./integrations/generic/mcp-server.js"),
    import("./integrations/opencode/lazy-skill.js"),
  ]);
  const skill = createLazyOpenCodeSkill();
  installShutdownHandlers(skill);

  installStdioGuards();
  const server = new GenericMCPServer(() => skill.tools(), { transport: "stdio" });
  await server.connectStdio();
}

async function runRestCommand(args: string[]): Promise<void> {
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

  const [{ RestAPI }, { createOpenCodeSkill }] = await Promise.all([
    import("./integrations/generic/rest-api.js"),
    import("./integrations/opencode/index.js"),
  ]);
  const skill = await createOpenCodeSkill();
  installShutdownHandlers(skill);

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

  if (command === "claude-hook") {
    await runClaudeHookCommand(args);
    return;
  }

  if (command === "knowledge") {
    await runKnowledgeCommand(args);
    return;
  }

  if (command === "mcp") {
    await runMcpCommand();
    return;
  }

  if (command === "rest") {
    await runRestCommand(args);
    return;
  }

  console.error(`Unknown command: ${command}`);
  printUsage();
  process.exitCode = 1;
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
    if (process.argv[2] === "mcp") {
      console.error(describeMcpStartupFailure(error, resolveCliPath()));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  });
}
