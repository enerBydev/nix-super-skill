// MCP/OpenCode protocol handlers

import { Ajv, ValidateFunction } from "ajv";
import { Tool, ToolResult, errorResult } from "./types.js";
import { getLogger, summarizeErrorForLog } from "./logger.js";
import { ToolAnnotations, toolAnnotations } from "./tool-safety.js";

const logger = getLogger();

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
  annotations?: ToolAnnotations;
}

export interface MCPResource {
  uri: string;
  name: string;
  description?: string;
  mimeType?: string;
  text?: string;
  /**
   * Lazily loaded content for file-backed resources, used when `text` is
   * absent. It may throw (for example when the packaged file is missing);
   * resources/read reports that error to the client.
   */
  read?: () => string | Promise<string>;
}

export interface MCPPrompt {
  name: string;
  description: string;
  template?: string;
  arguments?: Array<{
    name: string;
    description: string;
    required: boolean;
  }>;
}

// Tool arguments are validated by AJV, which is happy to chew through very
// large documents. Cap them so a multi-megabyte payload cannot wedge the server.
export const DEFAULT_MAX_ARGUMENT_BYTES = 4 * 1024 * 1024;

function measureArgumentBytes(args: Record<string, unknown>): number {
  try {
    return Buffer.byteLength(JSON.stringify(args) ?? "");
  } catch {
    // Circular structures cannot be serialized; let AJV reject them.
    return 0;
  }
}

export interface AgentProtocolOptions {
  maxArgumentBytes?: number;
  /**
   * Resolves the tool inventory on first use (see ensureTools). It lets a
   * server answer the MCP handshake before building an expensive tool set.
   */
  loadTools?: () => Promise<Tool[]>;
}

export class AgentProtocol {
  private tools: Map<string, Tool> = new Map();
  private validators: Map<string, ValidateFunction> = new Map();
  private ajv = new Ajv({ allErrors: true, strict: false, useDefaults: true });
  private resources: Map<string, MCPResource> = new Map();
  private prompts: Map<string, MCPPrompt> = new Map();
  private maxArgumentBytes: number;
  private loadTools: (() => Promise<Tool[]>) | undefined;
  private toolsLoading: Promise<void> | undefined;

  constructor(tools: Tool[] = [], options: AgentProtocolOptions = {}) {
    this.maxArgumentBytes = options.maxArgumentBytes ?? DEFAULT_MAX_ARGUMENT_BYTES;
    this.loadTools = options.loadTools;
    for (const tool of tools) {
      this.registerTool(tool);
    }
  }

  /**
   * Registers lazily-provided tools exactly once. It is a no-op when the
   * protocol was built with a plain tool array. A failed load is forgotten so
   * a later request can retry instead of caching the failure forever.
   */
  async ensureTools(): Promise<void> {
    if (!this.loadTools) return;
    this.toolsLoading ??= this.loadTools()
      .then((tools) => {
        for (const tool of tools) this.registerTool(tool);
      })
      .catch((error: unknown) => {
        this.toolsLoading = undefined;
        throw error;
      });
    await this.toolsLoading;
  }

  registerTool(tool: Tool): void {
    this.tools.set(tool.name, tool);
    this.validators.set(tool.name, this.ajv.compile(tool.parameters));
  }

  registerResource(resource: MCPResource): void {
    this.resources.set(resource.uri, resource);
  }

  registerPrompt(prompt: MCPPrompt): void {
    this.prompts.set(prompt.name, prompt);
  }

  // MCP Tools
  listTools(): MCPTool[] {
    return Array.from(this.tools.values()).map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters,
      annotations: toolAnnotations(tool.name),
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return errorResult(`Tool not found: ${name}`);
    }

    const argumentBytes = measureArgumentBytes(args);
    if (argumentBytes > this.maxArgumentBytes) {
      return errorResult(
        `Invalid arguments for ${name}: arguments are ${argumentBytes} bytes, exceeding the ${this.maxArgumentBytes} byte limit`,
        { code: "INVALID_ARGUMENTS", reason: "SIZE_LIMIT", sizeBytes: argumentBytes, maxBytes: this.maxArgumentBytes }
      );
    }

    const validate = this.validators.get(name);
    if (validate && !validate(args)) {
      const issues = (validate.errors ?? []).map((issue) => ({
        path: issue.instancePath || "/",
        keyword: issue.keyword,
        message: issue.message ?? "is invalid",
      }));
      const details = issues.map((issue) => `${issue.path} ${issue.message}`).join("; ");
      return errorResult(`Invalid arguments for ${name}: ${details}`, {
        code: "INVALID_ARGUMENTS",
        reason: "SCHEMA",
        issues,
      });
    }

    logger.debug({ tool: name }, "Calling tool");
    try {
      const result = await tool.execute(args);
      logger.debug({ tool: name, success: result.success }, "Tool completed");
      return result;
    } catch (error) {
      logger.error({ tool: name, error: summarizeErrorForLog(error) }, "Tool failed");
      return errorResult(String(error));
    }
  }

  // MCP Resources
  listResources(): MCPResource[] {
    return Array.from(this.resources.values());
  }

  async readResource(uri: string): Promise<{ contents: Array<{ uri: string; text: string }> }> {
    const resource = this.resources.get(uri);
    if (!resource) {
      throw new Error(`Resource not found: ${uri}`);
    }

    const text = resource.text ?? (resource.read ? await resource.read() : undefined);
    if (text === undefined) {
      throw new Error(`Resource has no text content: ${uri}`);
    }
    return {
      contents: [{ uri, text }],
    };
  }

  // MCP Prompts
  listPrompts(): MCPPrompt[] {
    // The template is rendered by getPrompt only; listing it would duplicate
    // the prompt text in every prompts/list response.
    return Array.from(this.prompts.values()).map(({ name, description, arguments: args }) => ({
      name,
      description,
      ...(args === undefined ? {} : { arguments: args }),
    }));
  }

  async getPrompt(name: string, args: Record<string, string> = {}): Promise<{
    messages: Array<{ role: string; content: { type: string; text: string } }>;
  }> {
    const prompt = this.prompts.get(name);
    if (!prompt) {
      throw new Error(`Prompt not found: ${name}`);
    }
    if (prompt.template === undefined) {
      throw new Error(`Prompt has no template: ${name}`);
    }
    for (const argument of prompt.arguments ?? []) {
      if (argument.required && args[argument.name] === undefined) {
        throw new Error(`Missing prompt argument: ${argument.name}`);
      }
    }

    const text = prompt.template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => args[key] ?? "");
    return {
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  }

  // OpenCode specific
  getOpenCodeTools(): Tool[] {
    return Array.from(this.tools.values());
  }

  async healthCheck(): Promise<{ status: string; checks: Record<string, { status: string }> }> {
    return {
      status: "ok",
      checks: {},
    };
  }
}

// MCP Server implementation
export interface MCPServerConfig {
  name: string;
  version: string;
}

export class MCPServer {
  private protocol: AgentProtocol;
  private config: MCPServerConfig;

  constructor(protocol: AgentProtocol, config: MCPServerConfig) {
    this.protocol = protocol;
    this.config = config;
  }

  async handleRequest(request: unknown): Promise<unknown> {
    if (typeof request !== "object" || request === null) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    const req = request as { jsonrpc?: string; method?: string; params?: unknown; id?: number | string };
    const id = req.id ?? null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    try {
      let result: unknown;
      switch (req.method) {
        case "initialize":
          result = this.handleInitialize(req.params as Record<string, unknown>);
          break;
        case "tools/list":
          result = this.handleToolsList();
          break;
        case "tools/call":
          result = await this.handleToolCall(req.params as { name: string; arguments: Record<string, unknown> });
          break;
        case "resources/list":
          result = this.handleResourcesList();
          break;
        case "resources/read":
          result = await this.handleResourceRead(req.params as { uri: string });
          break;
        case "prompts/list":
          result = this.handlePromptsList();
          break;
        case "prompts/get":
          result = await this.handlePromptGet(req.params as { name: string; arguments?: Record<string, string> });
          break;
        default:
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: `Method not found: ${req.method}` },
          };
      }
      return req.id === undefined ? undefined : { jsonrpc: "2.0", id, result };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  private handleInitialize(_params: Record<string, unknown>): unknown {
    return {
      protocolVersion: "2024-11-05",
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      serverInfo: {
        name: this.config.name,
        version: this.config.version,
      },
    };
  }

  private handleToolsList(): unknown {
    return { tools: this.protocol.listTools() };
  }

  private async handleToolCall(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown> {
    const result = await this.protocol.callTool(params.name, params.arguments);
    if (result.success) {
      return { content: [{ type: "text", text: JSON.stringify(result.data ?? null) }] };
    }
    return { isError: true, content: [{ type: "text", text: result.error ?? "Unknown error" }] };
  }

  private handleResourcesList(): unknown {
    return { resources: this.protocol.listResources() };
  }

  private async handleResourceRead(params: { uri: string }): Promise<unknown> {
    return this.protocol.readResource(params.uri);
  }

  private handlePromptsList(): unknown {
    return { prompts: this.protocol.listPrompts() };
  }

  private async handlePromptGet(params: { name: string; arguments?: Record<string, string> }): Promise<unknown> {
    return this.protocol.getPrompt(params.name, params.arguments);
  }
}