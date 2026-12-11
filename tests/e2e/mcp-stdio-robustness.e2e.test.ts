import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// These tests spawn the real stdio MCP server (the compiled CLI running
// `mcp`) and talk to it over its actual stdin/stdout pipes. No module mocks.

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = join(root, "dist/cli.js");

interface JsonRpcResponse {
  jsonrpc: string;
  id?: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

interface ReceivedLine {
  text: string;
  parsed?: JsonRpcResponse;
}

class StdioSession {
  readonly child: ChildProcessWithoutNullStreams;
  readonly lines: ReceivedLine[] = [];
  stderr = "";
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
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
        let parsed: JsonRpcResponse | undefined;
        try {
          parsed = JSON.parse(text) as JsonRpcResponse;
        } catch {
          parsed = undefined;
        }
        this.lines.push({ text, parsed });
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

  writeRaw(payload: string): void {
    this.child.stdin.write(payload);
  }

  write(message: Record<string, unknown>): void {
    this.writeRaw(`${JSON.stringify(message)}\n`);
  }

  async waitFor(predicate: () => boolean, timeoutMs = 20000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for stdio output. stderr: ${this.stderr.slice(-2000)}`);
      }
      await new Promise<void>((wake) => {
        this.waiters.push(wake);
        setTimeout(wake, 25);
      });
    }
  }

  responses(): JsonRpcResponse[] {
    return this.lines.flatMap((line) => (line.parsed ? [line.parsed] : []));
  }

  async request(message: Record<string, unknown>, timeoutMs = 20000): Promise<JsonRpcResponse> {
    this.write(message);
    await this.waitFor(() => this.responses().some((response) => response.id === message["id"]), timeoutMs);
    return this.responses().find((response) => response.id === message["id"])!;
  }

  async initialize(): Promise<void> {
    const response = await this.request({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "stdio-regression", version: "1.0.0" } },
    });
    expect(response.error).toBeUndefined();
    this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  close(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    this.child.stdin.end();
    return this.exit;
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }
}

const sessions: StdioSession[] = [];
const tempDirs: string[] = [];

function isolatedEnv(): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-stdio-regression-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "data"), { recursive: true });
  const configPath = join(dir, "config.yaml");
  writeFileSync(configPath, "");
  return {
    NIX_SUPER_SKILL_CONFIG: configPath,
    NIX_SUPER_SKILL_DATA_DIR: join(dir, "data"),
    NIX_SUPER_SKILL_LOG_LEVEL: "debug",
  };
}

function startSession(env: Record<string, string>): StdioSession {
  const session = new StdioSession(env);
  sessions.push(session);
  return session;
}

function expectOnlyJsonRpcOnStdout(session: StdioSession): void {
  expect(session.lines.length).toBeGreaterThan(0);
  for (const line of session.lines) {
    expect(line.parsed, `non JSON-RPC stdout line: ${line.text.slice(0, 200)}`).toBeDefined();
    expect(line.parsed?.jsonrpc).toBe("2.0");
  }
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

describe("MCP stdio server protocol cleanliness", () => {
  it("writes only JSON-RPC to stdout while logging to stderr", async () => {
    const session = startSession(isolatedEnv());
    await session.initialize();
    const listed = await session.request({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listed.error).toBeUndefined();
    expect(Array.isArray((listed.result?.["tools"] as unknown[]) ?? [])).toBe(true);

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
    // Logs still happen, but only on stderr.
    expect(session.stderr).toContain('"level"');
  }, 60000);

  it("rejects an oversized tool-call payload and keeps serving later requests", async () => {
    const session = startSession(isolatedEnv());
    await session.initialize();

    // ~6 MiB of valid string arguments: large enough to be rejected by the
    // argument guard, small enough to arrive intact.
    const oversizedValue = "x".repeat(6 * 1024 * 1024);
    session.write({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: oversizedValue } },
    });

    await session.waitFor(() => session.responses().some((response) => response.id === 3), 60000);
    const rejected = session.responses().find((response) => response.id === 3)!;
    expect(rejected.result?.["isError"]).toBe(true);
    expect(JSON.stringify(rejected.result?.["content"])).toContain("exceeding the");

    // The connection is still healthy: a normal request is answered afterwards.
    const followed = await session.request({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "1 + 1" } },
    });
    expect(followed.error).toBeUndefined();
    expect(JSON.stringify(followed.result?.["content"])).toContain("2");

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 180000);

  it("answers an oversized JSON-RPC message with a structured error and keeps serving", async () => {
    const session = startSession(isolatedEnv());
    await session.initialize();

    // The default transport bound is 10 MiB; this message is just over it.
    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "y".repeat(11 * 1024 * 1024) } },
    });
    session.writeRaw(`${oversized}\n`);

    await session.waitFor(() => session.responses().some((response) => response.error?.code === -32600), 60000);
    const error = session.responses().find((response) => response.error?.code === -32600)!;
    expect(error.error?.message).toContain("exceeds maximum size");

    // The server survived the oversized frame and still answers new requests.
    const followed = await session.request({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    expect(followed.error).toBeUndefined();

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 120000);

  it("exits cleanly when the client closes its stdout reader", async () => {
    const session = startSession(isolatedEnv());
    await session.initialize();

    // Simulate a client that stops reading: destroy our end of the server's stdout.
    session.child.stdout.destroy();
    // Provoke a write on the broken pipe.
    session.write({ jsonrpc: "2.0", id: 7, method: "tools/list" });

    const exit = await Promise.race([
      session.exit,
      new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) =>
        setTimeout(() => resolveExit({ code: -1, signal: null }), 20000)
      ),
    ]);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(session.stderr).not.toContain("Unhandled 'error' event");
    expect(session.stderr).not.toMatch(/EPIPE[\s\S]*at /);
  }, 60000);
});
