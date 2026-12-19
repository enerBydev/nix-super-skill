import { afterEach, describe, expect, it } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Protocol conformance tests for the real stdio MCP server: the compiled CLI
// running `mcp`, driven over its actual stdin/stdout pipes. No module mocks.

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = join(root, "dist/cli.js");
const packageManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

interface ReceivedLine {
  text: string;
  parsed?: JsonRpcMessage;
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
        let parsed: JsonRpcMessage | undefined;
        try {
          parsed = JSON.parse(text) as JsonRpcMessage;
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

  write(message: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  writeRaw(payload: string): void {
    this.child.stdin.write(payload);
  }

  async waitFor(predicate: () => boolean, timeoutMs = 30000): Promise<void> {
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

  responses(): JsonRpcMessage[] {
    return this.lines.flatMap((line) => (line.parsed ? [line.parsed] : []));
  }

  responseFor(id: number | string): JsonRpcMessage | undefined {
    return this.responses().find((response) => response.id === id);
  }

  async request(message: Record<string, unknown>, timeoutMs = 30000): Promise<JsonRpcMessage> {
    this.write(message);
    const id = message["id"];
    if (typeof id !== "number" && typeof id !== "string") throw new Error("request needs an id");
    await this.waitFor(() => this.responseFor(id) !== undefined, timeoutMs);
    return this.responseFor(id)!;
  }

  async initialize(id = 1, protocolVersion = "2025-06-18"): Promise<JsonRpcMessage> {
    const response = await this.request({
      jsonrpc: "2.0",
      id,
      method: "initialize",
      params: { protocolVersion, capabilities: {}, clientInfo: { name: "conformance", version: "1.0.0" } },
    });
    this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
    return response;
  }

  async close(): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
    this.child.stdin.end();
    return this.exit;
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }
}

const sessions: StdioSession[] = [];
const tempDirs: string[] = [];

function isolatedEnv(overrides: Record<string, string> = {}): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), "mcp-conformance-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, "data"), { recursive: true });
  const configPath = join(dir, "config.yaml");
  writeFileSync(configPath, "");
  return {
    NIX_SUPER_SKILL_CONFIG: configPath,
    NIX_SUPER_SKILL_DATA_DIR: join(dir, "data"),
    ...overrides,
  };
}

function startSession(env: Record<string, string> = isolatedEnv()): StdioSession {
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

describe("MCP lifecycle", () => {
  it("rejects requests before initialize but allows ping, and rejects a second initialize", async () => {
    const session = startSession();

    // notifications/initialized before the handshake must not count as one.
    session.write({ jsonrpc: "2.0", method: "notifications/initialized" });
    const earlyList = await session.request({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(earlyList.error).toMatchObject({ code: -32002, data: { code: "SERVER_NOT_INITIALIZED" } });

    const earlyCall = await session.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "1 + 1" } },
    });
    expect(earlyCall.error?.code).toBe(-32002);

    // ping is explicitly allowed before initialization by the lifecycle spec.
    const ping = await session.request({ jsonrpc: "2.0", id: 3, method: "ping" });
    expect(ping.error).toBeUndefined();
    expect(ping.result).toEqual({});

    // A malformed initialize is rejected and does not complete the handshake.
    const badInit = await session.request({ jsonrpc: "2.0", id: 4, method: "initialize", params: {} });
    expect(badInit.error).toMatchObject({ code: -32602, data: { code: "INVALID_PARAMS", method: "initialize" } });

    const first = await session.initialize(5, "2025-06-18");
    expect(first.error).toBeUndefined();
    expect(first.result?.["protocolVersion"]).toBe("2025-06-18");

    // A repeated initialize must not renegotiate or downgrade the session.
    const second = await session.request({
      jsonrpc: "2.0",
      id: 6,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "downgrade", version: "1.0.0" } },
    });
    expect(second.error).toMatchObject({ code: -32600, data: { code: "ALREADY_INITIALIZED" } });

    const listed = await session.request({ jsonrpc: "2.0", id: 7, method: "tools/list" });
    expect(listed.error).toBeUndefined();

    const unknown = await session.request({ jsonrpc: "2.0", id: 8, method: "nix/nonexistent" });
    expect(unknown.error).toMatchObject({ code: -32601, data: { code: "METHOD_NOT_FOUND" } });

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);

  it("reports the real package version and useful instructions", async () => {
    const session = startSession();
    const initialized = await session.initialize();
    const serverInfo = initialized.result?.["serverInfo"] as { name?: string; version?: string } | undefined;
    expect(serverInfo?.name).toBe("nix-super-skill");
    expect(serverInfo?.version).toBe(packageManifest.version);
    const instructions = initialized.result?.["instructions"];
    expect(typeof instructions).toBe("string");
    expect((instructions as string).length).toBeGreaterThan(50);
    expect(instructions as string).toContain("nix.eval");

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);
});

describe("MCP tool argument errors", () => {
  it("returns -32602 with structured details for schema-invalid arguments", async () => {
    const session = startSession();
    await session.initialize();

    const invalid = await session.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: 5 } },
    });
    expect(invalid.error?.code).toBe(-32602);
    expect(invalid.error?.message).toContain("nix.eval");
    expect(invalid.error?.data).toMatchObject({ code: "INVALID_ARGUMENTS", reason: "SCHEMA", tool: "nix.eval" });
    expect(invalid.error?.data?.["issues"]).toEqual([
      { path: "/expression", keyword: "type", message: "must be string" },
    ]);

    const missingName = await session.request({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {},
    });
    expect(missingName.error?.code).toBe(-32602);
    expect(missingName.error?.data).toMatchObject({ code: "INVALID_PARAMS", method: "tools/call" });
    expect(JSON.stringify(missingName.error?.data)).toContain("params.name");

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);

  it("bounds the issue list instead of dumping every validation failure", async () => {
    const session = startSession();
    await session.initialize();

    const bogus: Record<string, number> = {};
    for (let index = 0; index < 40; index++) bogus[`bogus${index}`] = index;
    const response = await session.request({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "nix.eval", arguments: bogus },
    });

    expect(response.error?.code).toBe(-32602);
    const data = response.error?.data ?? {};
    const issues = data["issues"] as Array<Record<string, unknown>>;
    expect(Array.isArray(issues)).toBe(true);
    expect(issues.length).toBeLessThanOrEqual(10);
    expect(data["truncated"]).toBe(true);
    expect(data["issueCount"]).toBeGreaterThan(issues.length);
    for (const issue of issues) {
      expect(Object.keys(issue).every((key) => ["path", "keyword", "message"].includes(key))).toBe(true);
      expect(String(issue["message"]).length).toBeLessThanOrEqual(200);
    }
    // The whole structured payload stays small; no raw zod dump.
    expect(JSON.stringify(response.error).length).toBeLessThan(4096);
    expect(response.error?.message.length).toBeLessThan(2048);

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);

  it("keeps the argument size bound as a tool error and the connection alive", async () => {
    const session = startSession();
    await session.initialize();

    session.write({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "x".repeat(5 * 1024 * 1024) } },
    });
    await session.waitFor(() => session.responseFor(2) !== undefined, 60000);
    const oversized = session.responseFor(2)!;
    expect(oversized.error).toBeUndefined();
    expect(oversized.result?.["isError"]).toBe(true);
    expect(JSON.stringify(oversized.result?.["content"])).toContain("exceeding the");

    const followed = await session.request({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "1 + 1" } },
    });
    expect(followed.error).toBeUndefined();
    expect(JSON.stringify(followed.result?.["content"])).toContain("2");

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 180000);
});

describe("MCP logging configuration", () => {
  it("starts and serves with LOG_PRETTY=true when pino-pretty is not installed", async () => {
    const session = startSession(isolatedEnv({ NIX_SUPER_SKILL_LOG_PRETTY: "true" }));
    const initialized = await session.initialize();
    expect(initialized.error).toBeUndefined();
    expect(initialized.result?.["serverInfo"]).toMatchObject({ name: "nix-super-skill" });

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
    expect(session.stderr).toContain("pino-pretty is not installed");
  }, 60000);
});

describe("MCP prompts and resources", () => {
  it("lists and serves the nix-workflow prompt and the skill documents", async () => {
    const session = startSession();
    await session.initialize();

    const prompts = await session.request({ jsonrpc: "2.0", id: 2, method: "prompts/list" });
    expect(prompts.error).toBeUndefined();
    const promptList = prompts.result?.["prompts"] as Array<{
      name: string;
      arguments?: Array<{ name: string; required?: boolean }>;
    }>;
    expect(promptList.map((prompt) => prompt.name)).toEqual(["nix-workflow", "nix-knowledge"]);
    expect(promptList[0]?.arguments).toEqual([
      { name: "task", description: expect.any(String), required: true },
    ]);

    const rendered = await session.request({
      jsonrpc: "2.0",
      id: 3,
      method: "prompts/get",
      params: { name: "nix-workflow", arguments: { task: "evaluate 1 + 1" } },
    });
    const messages = rendered.result?.["messages"] as Array<{
      role: string;
      content: { type: string; text: string };
    }>;
    expect(messages[0]?.role).toBe("user");
    expect(messages[0]?.content.text).toContain("call a Nix tool before running the nix CLI");
    expect(messages[0]?.content.text).toContain("USAGE.md");
    expect(messages[0]?.content.text).toContain("evaluate 1 + 1");

    const missingArgument = await session.request({
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "nix-workflow", arguments: {} },
    });
    expect(missingArgument.error?.message).toContain("Missing prompt argument: task");

    const unknownPrompt = await session.request({
      jsonrpc: "2.0",
      id: 5,
      method: "prompts/get",
      params: { name: "missing" },
    });
    expect(unknownPrompt.error?.message).toContain("Prompt not found: missing");

    const resources = await session.request({ jsonrpc: "2.0", id: 6, method: "resources/list" });
    const resourceList = resources.result?.["resources"] as Array<{ uri: string; mimeType?: string }>;
    expect(resourceList.map((resource) => resource.uri)).toEqual([
      "skill://nix-super-skill/SKILL.md",
      "skill://nix-super-skill/USAGE.md",
    ]);
    expect(resourceList[0]?.mimeType).toBe("text/markdown");

    const read = await session.request({
      jsonrpc: "2.0",
      id: 7,
      method: "resources/read",
      params: { uri: "skill://nix-super-skill/SKILL.md" },
    });
    const contents = read.result?.["contents"] as Array<{ uri: string; text: string }>;
    expect(contents[0]?.uri).toBe("skill://nix-super-skill/SKILL.md");
    expect(contents[0]?.text).toContain("# Nix Super Skill");

    const unknownResource = await session.request({
      jsonrpc: "2.0",
      id: 8,
      method: "resources/read",
      params: { uri: "skill://nix-super-skill/missing.md" },
    });
    expect(unknownResource.error?.message).toContain("Resource not found");

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);
});

describe("MCP JSON-RPC frame validation", () => {
  it("answers malformed frames with -32700/-32600 and keeps serving", async () => {
    const session = startSession();
    await session.initialize();

    session.writeRaw("this is not json\n");
    await session.waitFor(() => session.responses().some((response) => response.error?.code === -32700));

    // JSON-RPC batches are not part of MCP.
    session.writeRaw(`${JSON.stringify([{ jsonrpc: "2.0", id: 20, method: "ping" }])}\n`);
    // Wrong member types and a null request id are invalid MCP requests.
    session.write({ jsonrpc: "2.0", id: 21, method: 5 });
    session.write({ jsonrpc: "1.0", id: 22, method: "ping" });
    session.write({ jsonrpc: "2.0", id: null, method: "ping" });

    await session.waitFor(
      () => session.responses().filter((response) => response.error?.code === -32600).length >= 4
    );
    const invalid = session.responses().filter((response) => response.error?.code === -32600);
    // A batch and a null-id request have no usable id; malformed single
    // requests echo theirs when it is a valid JSON-RPC id.
    expect(invalid.filter((response) => response.id === null)).toHaveLength(2);
    expect(invalid.flatMap((response) => (response.id === null ? [] : [response.id])).sort()).toEqual([21, 22]);

    const ping = await session.request({ jsonrpc: "2.0", id: 23, method: "ping" });
    expect(ping.error).toBeUndefined();
    expect(ping.result).toEqual({});

    const exit = await session.close();
    expect(exit.code).toBe(0);
    expectOnlyJsonRpcOnStdout(session);
  }, 60000);
});
