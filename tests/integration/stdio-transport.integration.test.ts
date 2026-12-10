import { describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import { ClaudeCodeMCPServer } from "../../src/integrations/claudecode/mcp-server.js";
import { CodexMCPServer } from "../../src/integrations/codex/mcp-server.js";
import { GenericMCPServer } from "../../src/integrations/generic/mcp-server.js";
import { successResult, type Tool } from "../../src/core/types.js";

const tools: Tool[] = [
  {
    name: "test.echo",
    description: "Echo a value",
    parameters: {
      type: "object",
      properties: { value: { type: "string" } },
      required: ["value"],
      additionalProperties: false,
    },
    execute: async (params) => successResult({ value: params.value }),
  },
  {
    name: "test.empty",
    description: "Return no data",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => successResult(undefined),
  },
  {
    name: "test.fail",
    description: "Fail without an error message",
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => ({ success: false }),
  },
];

interface JsonRpcMessage {
  id?: number | string;
  result?: { tools?: Array<{ name: string }>; content?: unknown; isError?: boolean };
  error?: { code: number; message: string; data?: unknown };
}

// StdioServerTransport reads process.stdin/process.stdout at construction time.
// Swap them for in-memory streams so the real transport can be driven by JSON-RPC
// without spawning a child process.
async function speakOverStdio(
  connect: () => Promise<void>,
  requests: string[],
  expectedResponses: number
): Promise<JsonRpcMessage[]> {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, "stdout")!;
  Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
  Object.defineProperty(process, "stdout", { value: stdout, configurable: true });

  const responses: JsonRpcMessage[] = [];
  let buffered = "";
  const onData = (chunk: Buffer): void => {
    buffered += chunk.toString("utf8");
    let newline = buffered.indexOf("\n");
    while (newline >= 0) {
      const line = buffered.slice(0, newline).trim();
      buffered = buffered.slice(newline + 1);
      if (line) responses.push(JSON.parse(line) as JsonRpcMessage);
      newline = buffered.indexOf("\n");
    }
  };
  stdout.on("data", onData);

  try {
    await connect();
    for (const request of requests) stdin.write(`${request}\n`);

    const deadline = Date.now() + 5000;
    while (responses.length < expectedResponses && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return responses;
  } finally {
    stdout.off("data", onData);
    stdin.destroy();
    stdout.destroy();
    Object.defineProperty(process, "stdin", stdinDescriptor);
    Object.defineProperty(process, "stdout", stdoutDescriptor);
  }
}

const initialize =
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"stdio-test","version":"1.0.0"}}}';
const initialized = '{"jsonrpc":"2.0","method":"notifications/initialized"}';
const listTools = '{"jsonrpc":"2.0","id":2,"method":"tools/list"}';
const callTool =
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"test.echo","arguments":{"value":"hello"}}}';
const noArgsCall =
  '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"test.echo"}}';
const emptyCall =
  '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"test.empty","arguments":{}}}';
const failingCall =
  '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"test.fail","arguments":{}}}';

function expectEchoSession(responses: JsonRpcMessage[]): void {
  const byId = new Map(responses.map((message) => [message.id, message]));
  expect([...byId.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6]);
  expect(byId.get(1)?.result).toMatchObject({ serverInfo: { name: "nix-super-skill" } });
  expect(byId.get(2)?.result?.tools?.map((tool) => tool.name)).toEqual(["test.echo", "test.empty", "test.fail"]);
  expect(byId.get(3)?.result?.content).toEqual([{ type: "text", text: JSON.stringify({ value: "hello" }) }]);
  // Missing arguments are normalized to {} before validation, which then
  // fails against the schema and is answered as an invalid-params protocol error.
  expect(byId.get(4)?.error?.code).toBe(-32602);
  expect(byId.get(4)?.error?.data).toMatchObject({ reason: "SCHEMA" });
  // Undefined tool data is serialized as JSON null.
  expect(byId.get(5)?.result?.content).toEqual([{ type: "text", text: "null" }]);
  // A failure without an error message falls back to the generic text.
  expect(byId.get(6)?.result).toMatchObject({ isError: true });
  expect(byId.get(6)?.result?.content).toEqual([{ type: "text", text: "Unknown error" }]);
}

describe("MCP servers over the real stdio transport", () => {
  it("serves the generic server through connectStdio", async () => {
    const server = new GenericMCPServer(tools, { transport: "stdio" });
    expectEchoSession(await speakOverStdio(
      () => server.connectStdio(),
      [initialize, initialized, listTools, callTool, noArgsCall, emptyCall, failingCall],
      6
    ));
  });

  it("serves the Claude Code server through connect", async () => {
    const server = new ClaudeCodeMCPServer(tools);
    expectEchoSession(await speakOverStdio(
      () => server.connect(),
      [initialize, initialized, listTools, callTool, noArgsCall, emptyCall, failingCall],
      6
    ));
  });

  it("serves the Codex server through connect", async () => {
    const server = new CodexMCPServer(tools);
    expectEchoSession(await speakOverStdio(
      () => server.connect(),
      [initialize, initialized, listTools, callTool, noArgsCall, emptyCall, failingCall],
      6
    ));
  });
});
