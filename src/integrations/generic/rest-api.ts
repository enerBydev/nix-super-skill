// Generic REST API Server

import Fastify, {
  FastifyInstance,
  FastifyRequest,
  FastifyReply,
} from "fastify";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ToolResult } from "../../core/types.js";

export interface RestAPIConfig {
  port: number;
  host?: string;
}

export class RestAPI {
  private protocol: AgentProtocol;
  private config: RestAPIConfig;
  private server: FastifyInstance | null = null;

  constructor(tools: Tool[], config: RestAPIConfig) {
    this.protocol = new AgentProtocol(tools);
    this.config = config;
  }

  async start(): Promise<void> {
    this.server = Fastify({
      logger: { level: "warn" },
    });

    // Health endpoint
    this.server.get("/health", async () => {
      const health = await this.protocol.healthCheck?.();
      return { ...health, status: "ok", timestamp: new Date().toISOString() };
    });

    // List tools
    this.server.get("/tools", async () => {
      return {
        tools: this.protocol.listTools(),
      };
    });

    // Call tool
    this.server.post<{
      Body: { name: string; arguments?: Record<string, unknown> };
    }>("/tools/call", async (request: FastifyRequest, reply: FastifyReply) => {
      const { name, arguments: args } = request.body as {
        name: string;
        arguments?: Record<string, unknown>;
      };
      const result: ToolResult = await this.protocol.callTool(name, args ?? {});
      if (result.success) {
        return reply.send({ success: true, data: result.data });
      }
      return reply.status(400).send({ success: false, error: result.error });
    });

    // List resources
    this.server.get("/resources", async () => {
      return {
        resources: this.protocol.listResources(),
      };
    });

    // Read resource
    this.server.get<{ Params: { uri: string } }>(
      "/resources/:uri",
      async (request: FastifyRequest<{ Params: { uri: string } }>) => {
        return this.protocol.readResource(request.params.uri);
      }
    );

    // List prompts
    this.server.get("/prompts", async () => {
      return {
        prompts: this.protocol.listPrompts(),
      };
    });

    // Get prompt
    this.server.get<{ Params: { name: string } }>(
      "/prompts/:name",
      async (request: FastifyRequest<{ Params: { name: string } }>) => {
        return this.protocol.getPrompt(request.params.name);
      }
    );

    await this.server.listen({
      port: this.config.port,
      host: this.config.host ?? "0.0.0.0",
    });
  }

  async stop(): Promise<void> {
    if (this.server) {
      await this.server.close();
    }
  }
}