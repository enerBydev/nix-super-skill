// MCP protocol conformance layer shared by every MCP server integration.
//
// The SDK Server implements the JSON-RPC plumbing but deliberately leaves some
// MCP lifecycle rules to the application: it answers `tools/list` before
// `initialize`, accepts a second `initialize` (which can renegotiate and
// downgrade the protocol version), and validates request params by throwing raw
// zod errors that surface as -32603 with the full, unbounded issue dump.
//
// This module closes those gaps at the protocol boundary:
//   - requests before `initialize` are rejected with -32002 (server not
//     initialized), except `ping`, which the lifecycle spec allows;
//   - a repeated `initialize` is rejected with -32600 and changes no state;
//   - known request params are validated first and answered with -32602 plus
//     bounded, structured issue data instead of a raw zod dump;
//   - outgoing error messages are truncated so user-controlled input (tool
//     names, paths, URIs) can never produce an unbounded protocol payload.

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type { Transport, TransportSendOptions } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  InitializeRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  PingRequestSchema,
  ReadResourceRequestSchema,
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  type CallToolResult,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type MessageExtraInfo,
} from "@modelcontextprotocol/sdk/types.js";
import { AgentProtocol } from "../core/agent-protocol.js";
import {
  MAX_ERROR_SUMMARY_LENGTH,
  boundIssues,
  issuesFromValidationError,
  summarizeIssues,
  truncateDetail,
} from "../core/error-details.js";
import { packageVersion } from "../core/version.js";

export const MCP_SERVER_NAME = "nix-super-skill";

/** Error code reserved for implementation-defined server errors, used for "initialize first". */
export const SERVER_NOT_INITIALIZED = -32002;

export const MCP_SERVER_INSTRUCTIONS =
  "When a task involves Nix, NixOS, nixpkgs, flakes, devenv, Home Manager or direnv, call a Nix tool " +
  "before running the nix CLI; use the CLI only when no tool covers the operation or the command is " +
  "interactive. Tools are named nix.<area>.<action>, for example nix.eval, nix.develop, nix.flake.show, " +
  "nix.devenv.up and nix.knowledge.query. Hosts may prefix tool names with the server name - the suffix " +
  "identifies the tool. Query nix.knowledge.query and nix.option before guessing option paths. Tool " +
  "arguments are validated against each tool's inputSchema; invalid arguments return JSON-RPC -32602 " +
  "with structured issue details.";

export function mcpServerInfo(): { name: string; version: string } {
  return { name: MCP_SERVER_NAME, version: packageVersion() };
}

/**
 * Builds an MCP Server with the standard Nix Super Skill handlers: tools,
 * resources, prompts, and a `tools/call` implementation that reports invalid
 * arguments as -32602 with bounded structured data.
 */
export function createMcpServer(protocol: AgentProtocol): Server {
  const server = new Server(mcpServerInfo(), {
    capabilities: {
      tools: {},
      resources: {},
      prompts: {},
    },
    instructions: MCP_SERVER_INSTRUCTIONS,
  });

  // Tools may be provided lazily: the handshake is answered before this runs,
  // and the first tools/list (or tools/call) builds the inventory.
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    await protocol.ensureTools();
    return {
      tools: protocol.listTools().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    };
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: protocol.listResources(),
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => protocol.readResource(request.params.uri));

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: protocol.listPrompts(),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) =>
    protocol.getPrompt(request.params.name, request.params.arguments)
  );

  // `tools/call` is handled through the fallback instead of setRequestHandler:
  // the SDK's registration wrapper re-validates params and throws its own
  // McpError with a raw zod dump, which we cannot replace. The fallback is the
  // documented extension point and lets us own both validation and error shape.
  server.fallbackRequestHandler = async (request) => {
    if (request.method === "tools/call") {
      return handleToolCall(protocol, request);
    }
    throw rpcError(-32601, `Method not found: ${request.method}`, {
      code: "METHOD_NOT_FOUND",
      method: request.method,
    });
  };

  return server;
}

async function handleToolCall(protocol: AgentProtocol, request: JSONRPCRequest): Promise<CallToolResult> {
  const parsed = CallToolRequestSchema.safeParse(request);
  if (!parsed.success) {
    const bounded = issuesFromValidationError(parsed.error);
    throw rpcError(-32602, `Invalid tools/call parameters: ${summarizeIssues(bounded)}`, {
      code: "INVALID_PARAMS",
      method: "tools/call",
      issues: bounded.issues,
      issueCount: bounded.issueCount,
      truncated: bounded.truncated,
    });
  }

  const { name, arguments: args } = parsed.data.params;
  await protocol.ensureTools();
  const result = await protocol.callTool(name, args ?? {});
  if (result.success) {
    return { content: [{ type: "text", text: JSON.stringify(result.data ?? null) }] };
  }

  const metadata = result.metadata ?? {};
  // Argument-bound violations stay tool errors (isError) so a huge payload is
  // visible to the caller without turning into a protocol failure.
  if (metadata["code"] === "INVALID_ARGUMENTS" && metadata["reason"] !== "SIZE_LIMIT") {
    const rawIssues = Array.isArray(metadata["issues"])
      ? (metadata["issues"] as Array<{ path?: unknown; keyword?: unknown; message?: unknown }>)
      : [];
    const bounded = boundIssues(
      rawIssues.map((issue) => ({
        path: String(issue.path ?? "/"),
        ...(issue.keyword === undefined ? {} : { keyword: String(issue.keyword) }),
        message: String(issue.message ?? "is invalid"),
      }))
    );
    throw rpcError(-32602, result.error ?? `Invalid arguments for ${name}`, {
      tool: name,
      code: "INVALID_ARGUMENTS",
      reason: "SCHEMA",
      issues: bounded.issues,
      issueCount: bounded.issueCount,
      truncated: bounded.truncated,
    });
  }
  return { isError: true, content: [{ type: "text", text: result.error ?? "Unknown error" }] };
}

function rpcError(code: number, message: string, data?: Record<string, unknown>): Error {
  const error = new Error(truncateDetail(message, MAX_ERROR_SUMMARY_LENGTH));
  Object.assign(error, { code, ...(data === undefined ? {} : { data }) });
  return error;
}

interface RequestSchemaLike {
  safeParse(data: unknown): { success: boolean; error?: unknown };
}

const REQUEST_SCHEMAS: Record<string, RequestSchemaLike> = {
  initialize: InitializeRequestSchema,
  ping: PingRequestSchema,
  "tools/list": ListToolsRequestSchema,
  "tools/call": CallToolRequestSchema,
  "resources/list": ListResourcesRequestSchema,
  "resources/read": ReadResourceRequestSchema,
  "prompts/list": ListPromptsRequestSchema,
  "prompts/get": GetPromptRequestSchema,
};

/**
 * Transport wrapper that enforces the MCP lifecycle and validates request
 * params before the SDK can turn them into raw internal errors.
 */
export class McpConformanceTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (<T extends JSONRPCMessage>(message: T, extra?: MessageExtraInfo) => void) | undefined;

  setProtocolVersion = (version: string): void => {
    this.inner.setProtocolVersion?.(version);
  };

  private initialized = false;

  constructor(private readonly inner: Transport) {
    this.inner.onclose = () => this.onclose?.();
    this.inner.onerror = (error) => this.onerror?.(error);
    this.inner.onmessage = (message, extra) => this.receive(message, extra);
  }

  get sessionId(): string | undefined {
    return this.inner.sessionId;
  }

  set sessionId(value: string | undefined) {
    this.inner.sessionId = value;
  }

  start(): Promise<void> {
    return this.inner.start();
  }

  close(): Promise<void> {
    return this.inner.close();
  }

  send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if (isJSONRPCErrorResponse(message) && message.error.message.length > MAX_ERROR_SUMMARY_LENGTH) {
      message = {
        ...message,
        error: {
          ...message.error,
          message: truncateDetail(message.error.message, MAX_ERROR_SUMMARY_LENGTH),
        },
      };
    }
    return this.inner.send(message, options);
  }

  private receive(message: JSONRPCMessage, extra?: MessageExtraInfo): void {
    if (isJSONRPCRequest(message)) {
      this.receiveRequest(message, extra);
      return;
    }
    if (isJSONRPCNotification(message)) {
      // The initialized notification is meaningless before the handshake.
      if (message.method === "notifications/initialized" && !this.initialized) return;
      this.onmessage?.(message, extra);
      return;
    }
    this.onmessage?.(message, extra);
  }

  private receiveRequest(request: JSONRPCRequest, extra?: MessageExtraInfo): void {
    if (request.method === "initialize") {
      if (this.initialized) {
        void this.send(
          errorResponse(
            request.id,
            -32600,
            "Server already initialized: initialize must be sent at most once per connection",
            { code: "ALREADY_INITIALIZED" }
          )
        );
        return;
      }
      const parsed = InitializeRequestSchema.safeParse(request);
      if (!parsed.success) {
        this.sendInvalidParams(request.id, request.method, parsed.error);
        return;
      }
      this.initialized = true;
      this.onmessage?.(request, extra);
      return;
    }

    if (!this.initialized && request.method !== "ping") {
      void this.send(
        errorResponse(
          request.id,
          SERVER_NOT_INITIALIZED,
          `Server not initialized: send initialize before ${request.method}`,
          { code: "SERVER_NOT_INITIALIZED", method: request.method }
        )
      );
      return;
    }

    const schema = REQUEST_SCHEMAS[request.method];
    if (schema) {
      const parsed = schema.safeParse(request);
      if (!parsed.success) {
        this.sendInvalidParams(request.id, request.method, parsed.error);
        return;
      }
    }
    this.onmessage?.(request, extra);
  }

  private sendInvalidParams(id: string | number, method: string, error: unknown): void {
    const bounded = issuesFromValidationError(error);
    void this.send(
      errorResponse(id, -32602, `Invalid ${method} parameters: ${summarizeIssues(bounded)}`, {
        code: "INVALID_PARAMS",
        method,
        issues: bounded.issues,
        issueCount: bounded.issueCount,
        truncated: bounded.truncated,
      })
    );
  }
}

function errorResponse(
  id: string | number,
  code: number,
  message: string,
  data?: Record<string, unknown>
): JSONRPCMessage {
  const error: { code: number; message: string; data?: Record<string, unknown> } = { code, message };
  if (data !== undefined) error.data = data;
  return { jsonrpc: "2.0", id, error };
}
