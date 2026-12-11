// Resilient MCP stdio transport.
//
// The stock SDK transport closes the connection when a message exceeds the
// read buffer or fails to parse, and stream errors (EPIPE) can escape as
// unhandled events. This transport keeps the protocol channel clean instead:
// it bounds incoming messages, answers malformed or oversized input with a
// structured JSON-RPC error, and shuts down quietly when the peer goes away.

import { Readable, Writable } from "node:stream";
import { JSONRPCMessage, JSONRPCMessageSchema } from "@modelcontextprotocol/sdk/types.js";
import { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";

export const DEFAULT_MAX_MESSAGE_BYTES = 10 * 1024 * 1024;

// Bytes kept from an oversized message so its request id can still be echoed
// back in the error response. The payload itself is discarded.
const OVERSIZED_PREFIX_BYTES = 4096;

const NEWLINE = 0x0a;

export interface StdioTransportOptions {
  /** Maximum size of a single JSON-RPC message (line) in bytes. */
  maxMessageBytes?: number;
}

type RequestId = number | string | null;

export class ResilientStdioServerTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  private readonly input: Readable;
  private readonly output: Writable;
  private readonly maxMessageBytes: number;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private linePrefix = Buffer.alloc(0);
  private discardingOversizedMessage = false;
  private started = false;
  private closed = false;

  constructor(
    input: Readable = process.stdin,
    output: Writable = process.stdout,
    options: StdioTransportOptions = {}
  ) {
    this.input = input;
    this.output = output;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
  }

  private readonly handleData = (rawChunk: Buffer | string): void => {
    if (this.closed) return;
    let data = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(String(rawChunk));

    while (data.length > 0) {
      if (this.discardingOversizedMessage) {
        const newline = data.indexOf(NEWLINE);
        if (newline < 0) {
          return;
        }
        data = data.subarray(newline + 1);
        this.finishOversizedMessage();
        continue;
      }

      const newline = data.indexOf(NEWLINE);
      const piece = newline < 0 ? data : data.subarray(0, newline);
      if (piece.length > 0) {
        if (this.linePrefix.length < OVERSIZED_PREFIX_BYTES) {
          const remaining = OVERSIZED_PREFIX_BYTES - this.linePrefix.length;
          this.linePrefix = Buffer.concat([this.linePrefix, piece.subarray(0, remaining)]);
        }
        this.pending.push(piece);
        this.pendingBytes += piece.length;
      }

      if (newline < 0) {
        if (this.pendingBytes > this.maxMessageBytes) this.beginOversizedMessage();
        return;
      }

      data = data.subarray(newline + 1);
      const line = this.pending.length > 0 ? Buffer.concat(this.pending, this.pendingBytes) : Buffer.alloc(0);
      const prefix = this.linePrefix.toString("utf8");
      this.pending = [];
      this.pendingBytes = 0;
      this.linePrefix = Buffer.alloc(0);
      this.handleLine(line, prefix);
    }
  };

  private readonly handleStreamError = (error: Error): void => {
    if (this.closed) return;
    this.onerror?.(error);
    void this.close();
  };

  async start(): Promise<void> {
    if (this.started) {
      throw new Error("ResilientStdioServerTransport already started");
    }
    this.started = true;
    this.input.on("data", this.handleData);
    this.input.on("error", this.handleStreamError);
    // The input ending is not a transport close: in-flight tool calls must
    // still be able to write their responses before the process exits.
    // A closed reader must never surface as an unhandled 'error' event.
    this.output.on("error", this.handleStreamError);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.input.off("data", this.handleData);
    this.input.off("error", this.handleStreamError);
    this.output.off("error", this.handleStreamError);
    this.pending = [];
    this.pendingBytes = 0;
    // Release the read side so the process can exit once the peer is gone.
    this.input.destroy();
    this.onclose?.();
  }

  send(message: JSONRPCMessage): Promise<void> {
    if (this.closed || this.output.destroyed || this.output.writableEnded) {
      return Promise.resolve();
    }
    const payload = `${JSON.stringify(message)}\n`;
    return new Promise<void>((resolve) => {
      try {
        this.output.write(payload, () => resolve());
      } catch {
        resolve();
      }
    });
  }

  private handleLine(line: Buffer, prefix: string): void {
    if (line.length > this.maxMessageBytes) {
      this.sendOversizedError(prefix);
      return;
    }

    const text = line.toString("utf8").replace(/\r$/, "");
    if (text.trim().length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendError(null, -32700, "Parse error");
      return;
    }

    const message = JSONRPCMessageSchema.safeParse(parsed);
    if (!message.success) {
      this.sendError(this.extractRequestId(parsed), -32600, "Invalid Request");
      return;
    }
    this.onmessage?.(message.data);
  }

  private beginOversizedMessage(): void {
    this.pending = [];
    this.pendingBytes = 0;
    this.discardingOversizedMessage = true;
  }

  private finishOversizedMessage(): void {
    this.discardingOversizedMessage = false;
    this.sendOversizedError(this.linePrefix.toString("utf8"));
    this.linePrefix = Buffer.alloc(0);
  }

  private sendOversizedError(prefix: string): void {
    const id = this.extractRequestIdFromText(prefix);
    this.sendError(id, -32600, `JSON-RPC message exceeds maximum size of ${this.maxMessageBytes} bytes`);
  }

  private extractRequestId(parsed: unknown): RequestId {
    if (typeof parsed !== "object" || parsed === null) return null;
    const id = (parsed as { id?: unknown }).id;
    return typeof id === "number" || typeof id === "string" ? id : null;
  }

  // Best-effort id recovery from the prefix of an oversized (unparseable) message.
  private extractRequestIdFromText(prefix: string): RequestId {
    const match = /"id"\s*:\s*("(?:[^"\\]|\\.)*"|-?\d+)/.exec(prefix);
    if (!match?.[1]) return null;
    const raw = match[1];
    if (raw.startsWith('"')) {
      try {
        const value: unknown = JSON.parse(raw);
        if (typeof value === "string") return value;
      } catch {
        return null;
      }
      return null;
    }
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : null;
  }

  private sendError(id: RequestId, code: number, message: string): void {
    // JSON-RPC replies to unparseable or oversized requests with a null id;
    // the SDK's error type only models string|number ids, so cast at the boundary.
    const error = { jsonrpc: "2.0" as const, id, error: { code, message } };
    void this.send(error as JSONRPCMessage);
  }
}
