import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Startup regression guard for #184: the MCP server must answer `initialize`
// before it builds the skill context (knowledge stores, pipelines, 32 tools).
// These tests spawn the compiled CLI and talk to it over its real stdio pipes.

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = join(root, "dist", "cli.js");

// Budget for the initialize response, kept at 20 s deliberately:
// - it encodes the property the issue is about: the handshake must fit inside
//   the 30 s host health check that #184 was filed against;
// - the lazy path measured 1.0-3.4 s here (median ~2.3 s on a host at load
//   ~13), so 20 s is >=6x headroom and a cold CI runner adds scheduling
//   jitter, not a new module graph;
// - it is a coarse ceiling, not the primary guard: on a pathologically
//   saturated host even module loading can take tens of seconds (23.7 s was
//   measured for a larger graph on the #184 host), so a timing flake here
//   means the runner is as loaded as the host in the issue. The
//   blocked-data-directory test below is the real guard: it fails
//   deterministically, independent of machine speed, if the stores are opened
//   before the handshake.
const INITIALIZE_BUDGET_MS = 20_000;

interface JsonRpcResponse {
  jsonrpc: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface ReceivedResponse extends JsonRpcResponse {
  arrivedAt: number;
}

class StdioSession {
  readonly child: ChildProcessWithoutNullStreams;
  readonly responses: ReceivedResponse[] = [];
  stderr = "";
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  private readonly spawnedAt = performance.now();
  private buffer = "";
  private waiters: Array<() => void> = [];

  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [cli, "mcp"], {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let newline = this.buffer.indexOf("\n");
      while (newline >= 0) {
        const text = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        try {
          this.responses.push({ ...(JSON.parse(text) as JsonRpcResponse), arrivedAt: performance.now() });
        } catch {
          // A non JSON-RPC stdout line is asserted against by the protocol tests.
        }
        newline = this.buffer.indexOf("\n");
      }
      for (const wake of this.waiters.splice(0)) wake();
    });
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr += chunk;
    });
    this.exit = new Promise((resolveExit) => {
      this.child.on("exit", (code, signal) => resolveExit({ code, signal }));
    });
  }

  private async waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out after ${timeoutMs} ms waiting for stdio output. stderr: ${this.stderr.slice(-2000)}`);
      }
      await new Promise<void>((wake) => {
        this.waiters.push(wake);
        setTimeout(wake, 25);
      });
    }
  }

  async request(message: Record<string, unknown>, timeoutMs = INITIALIZE_BUDGET_MS): Promise<ReceivedResponse> {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    await this.waitFor(
      () => this.responses.some((response) => response.id === message["id"]),
      timeoutMs
    );
    return this.responses.find((response) => response.id === message["id"])!;
  }

  /** Sends initialize and returns the response plus the elapsed time since spawn. */
  async initialize(): Promise<{ elapsedMs: number; response: ReceivedResponse }> {
    const response = await this.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "startup-guard", version: "1.0.0" } },
    });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    return { elapsedMs: response.arrivedAt - this.spawnedAt, response };
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }
}

const sessions: StdioSession[] = [];
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "mcp-startup-"));
  tempDirs.push(dir);
  return dir;
}

function configFile(dir: string): string {
  const path = join(dir, "config.yaml");
  writeFileSync(path, "");
  return path;
}

function startSession(env: Record<string, string>): StdioSession {
  const session = new StdioSession(env);
  sessions.push(session);
  return session;
}

/** The signals must run the CLI shutdown (exit 0) instead of hanging on the stores. */
function terminateAndWait(
  session: StdioSession,
  signals: NodeJS.Signals[] = ["SIGTERM"],
  timeoutMs = 10_000
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  for (const signal of signals) session.child.kill(signal);
  return new Promise((resolveExit, rejectExit) => {
    const timer = setTimeout(() => rejectExit(new Error("process did not exit after SIGTERM")), timeoutMs);
    session.exit.then(
      (value) => {
        clearTimeout(timer);
        resolveExit(value);
      },
      (error) => {
        clearTimeout(timer);
        rejectExit(error);
      }
    );
  });
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    if (session.child.exitCode === null && session.child.signalCode === null) {
      session.kill();
      await session.exit;
    }
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("MCP initialize startup", () => {
  it("answers initialize before the skill stores are opened", async () => {
    const dir = tempDir();
    // A data directory that cannot host a database: both store backends fail
    // when they are opened against a path that is a regular file. With eager
    // initialization the process exits before answering; the lazy path
    // answers the handshake and reports the failure on first tool use.
    const blockedDataDir = join(dir, "data-is-a-file");
    writeFileSync(blockedDataDir, "not a directory\n");

    const session = startSession({
      NIX_SUPER_SKILL_CONFIG: configFile(dir),
      NIX_SUPER_SKILL_DATA_DIR: blockedDataDir,
      NIX_SUPER_SKILL_LOG_LEVEL: "error",
    });

    const { elapsedMs, response } = await session.initialize();
    expect(response.error).toBeUndefined();
    expect(response.result?.["serverInfo"]).toMatchObject({ name: "nix-super-skill" });
    expect(elapsedMs).toBeLessThan(INITIALIZE_BUDGET_MS);

    // The deferred failure is a protocol error on first use, not a dead server.
    const listed = await session.request({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listed.error).toBeDefined();
    expect(listed.error?.message).toContain("data-is-a-file");

    // A failed build opened nothing to close, so shutdown still exits cleanly.
    expect((await terminateAndWait(session)).code).toBe(0);
  });

  it(
    "serves the full 32-tool inventory on the first tools/list",
    async () => {
      const dir = tempDir();
      const session = startSession({
        NIX_SUPER_SKILL_CONFIG: configFile(dir),
        NIX_SUPER_SKILL_DATA_DIR: join(dir, "data"),
        NIX_SUPER_SKILL_LOG_LEVEL: "error",
      });

      const { elapsedMs, response } = await session.initialize();
      expect(response.error).toBeUndefined();
      expect(elapsedMs).toBeLessThan(INITIALIZE_BUDGET_MS);

      const listed = await session.request({ jsonrpc: "2.0", id: 2, method: "tools/list" }, 90_000);
      expect(listed.error).toBeUndefined();
      const tools = (listed.result?.["tools"] ?? []) as Array<{ name: string }>;
      const names = tools.map((tool) => tool.name);
      expect(names).toHaveLength(32);
      expect(new Set(names).size).toBe(names.length);
      expect(names).toEqual(
        expect.arrayContaining(["nix.eval", "nix.knowledge.query", "nix.pipeline.list", "nix.devenv.generate"])
      );

      // The stores built above are closed by the CLI shutdown, and a rapid
      // second SIGTERM awaits the same shutdown instead of killing the
      // process by its default action.
      expect(await terminateAndWait(session, ["SIGTERM", "SIGTERM"])).toEqual({ code: 0, signal: null });
    },
    120_000
  );
});
