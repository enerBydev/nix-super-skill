import { describe, expect, it } from "vitest";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { ResilientStdioServerTransport } from "../../src/integrations/stdio-transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

// Real streams and a real transport instance; no module mocks.

interface Harness {
  transport: ResilientStdioServerTransport;
  input: PassThrough;
  output: PassThrough;
  received: JSONRPCMessage[];
  replies: Array<Record<string, unknown>>;
  errors: Error[];
  closed: boolean;
}

async function createHarness(maxMessageBytes?: number): Promise<Harness> {
  const input = new PassThrough();
  const output = new PassThrough();
  const transport = new ResilientStdioServerTransport(input, output, maxMessageBytes ? { maxMessageBytes } : {});
  const harness: Harness = { transport, input, output, received: [], replies: [], errors: [], closed: false };

  let buffered = "";
  output.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let newline = buffered.indexOf("\n");
    while (newline >= 0) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      repliesPush(harness, line);
      newline = buffered.indexOf("\n");
    }
  });
  transport.onmessage = (message) => harness.received.push(message);
  transport.onerror = (error) => harness.errors.push(error);
  transport.onclose = () => {
    harness.closed = true;
  };
  await transport.start();
  return harness;
}

function repliesPush(harness: Harness, line: string): void {
  harness.replies.push(JSON.parse(line) as Record<string, unknown>);
}

const WAIT_TIMEOUT_MS = 10_000;

// Bounded predicate+deadline poll: waits for the observable effect of the
// transport instead of betting that 20 ms is enough on every machine.
async function waitFor(predicate: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${WAIT_TIMEOUT_MS} ms waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const initialize =
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"transport-test","version":"1.0.0"}}}';

describe("ResilientStdioServerTransport", () => {
  it("delivers well-formed messages and ignores blank lines", async () => {
    const harness = await createHarness();
    harness.input.write(`${initialize}\n\n{"jsonrpc":"2.0","method":"notifications/initialized"}\n`);
    await waitFor(() => harness.received.length === 2, "both messages to be delivered");
    expect(harness.received.map((message) => message["method"])).toEqual(["initialize", "notifications/initialized"]);
    expect(harness.replies).toEqual([]);
  });

  it("answers malformed JSON with a parse error and keeps the stream open", async () => {
    const harness = await createHarness();
    harness.input.write("this is not json\n");
    harness.input.write(`${initialize}\n`);
    await waitFor(
      () => harness.replies.length === 1 && harness.received.length === 1,
      "the parse error reply and the initialize delivery"
    );
    expect(harness.replies[0]).toMatchObject({ jsonrpc: "2.0", id: null, error: { code: -32700 } });
    expect(harness.received).toHaveLength(1);
    expect(harness.closed).toBe(false);
  });

  it("answers a structurally invalid request with invalid request, echoing its id", async () => {
    const harness = await createHarness();
    harness.input.write('{"jsonrpc":"2.0","id":9,"method":42}\n');
    await waitFor(() => harness.replies.length === 1, "the invalid request reply");
    expect(harness.replies[0]).toMatchObject({ jsonrpc: "2.0", id: 9, error: { code: -32600 } });
    expect(harness.received).toEqual([]);
  });

  it("rejects an oversized message with -32600, recovers its id, and processes the next message", async () => {
    const harness = await createHarness(1024);
    const oversized = JSON.stringify({
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "nix.eval", arguments: { expression: "z".repeat(4096) } },
    });
    harness.input.write(`${oversized}\n`);
    harness.input.write(`${initialize}\n`);
    await waitFor(
      () => harness.replies.length === 1 && harness.received.length === 1,
      "the oversized error and the initialize delivery"
    );
    expect(harness.replies[0]).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32600 } });
    expect(String((harness.replies[0] as { error: { message: string } }).error.message)).toContain("exceeds maximum size");
    expect(harness.received.map((message) => message["method"])).toEqual(["initialize"]);
    expect(harness.closed).toBe(false);
  });

  it("handles an oversized message split across chunks and still serves later ones", async () => {
    const harness = await createHarness(512);
    const head = '{"jsonrpc":"2.0","id":"big","method":"tools/call","params":{"name":"nix.eval","arguments":{"expression":"';
    const oversized = `${head}${"q".repeat(2048)}"}}}`;
    // Stream writes are ordered, so both chunks are processed in order without a wait.
    harness.input.write(oversized.slice(0, 600));
    harness.input.write(oversized.slice(600));
    harness.input.write("\n");
    harness.input.write(`${initialize}\n`);
    await waitFor(
      () => harness.replies.length === 1 && harness.received.length === 1,
      "the oversized error and the initialize delivery"
    );
    expect(harness.replies[0]).toMatchObject({ id: "big", error: { code: -32600 } });
    expect(harness.received.map((message) => message["method"])).toEqual(["initialize"]);
  });

  it("keeps serving messages after the input ends so in-flight calls can respond", async () => {
    const harness = await createHarness();
    const ended = once(harness.input, "end");
    harness.input.write(`${initialize}\n`);
    harness.input.end();
    await ended;
    await waitFor(() => harness.received.length === 1, "the initialize delivery");
    // Ending stdin does not close the transport: a pending handler may still
    // need to write its response.
    expect(harness.received).toHaveLength(1);
    expect(harness.closed).toBe(false);
    expect(harness.errors).toEqual([]);
  });

  it("survives a closed output reader without an unhandled error", async () => {
    const harness = await createHarness();
    harness.output.destroy();
    harness.input.write(`${initialize}\n`);
    await waitFor(() => harness.received.length === 1, "the initialize delivery");
    // The message is still processed; the dead pipe is swallowed silently.
    expect(harness.received).toHaveLength(1);

    // A real closed pipe surfaces as an 'error' event; it must close the
    // transport quietly instead of crashing the process.
    expect(() => {
      harness.output.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    }).not.toThrow();
    await waitFor(() => harness.closed, "the transport to close after the output error");
    expect(harness.closed).toBe(true);
  });

  it("closes when the input stream errors instead of throwing", async () => {
    const harness = await createHarness();
    const failure = Object.assign(new Error("read failed"), { code: "EIO" });
    harness.input.destroy(failure);
    await waitFor(() => harness.closed, "the transport to close after the input error");
    expect(harness.closed).toBe(true);
    expect(harness.errors).toHaveLength(1);
  });

  it("stops writing once closed", async () => {
    const harness = await createHarness();
    await harness.transport.close();
    await harness.transport.send({ jsonrpc: "2.0", id: 1, result: {} });
    expect(harness.replies).toEqual([]);
  });
});
