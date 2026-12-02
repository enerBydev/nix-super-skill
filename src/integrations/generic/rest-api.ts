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
  authToken?: string;
  healthCheck?: () => Promise<unknown>;
}

export class RestAPI {
  private protocol: AgentProtocol;
  private config: RestAPIConfig;
  private server: FastifyInstance | null = null;

  constructor(tools: Tool[], config: RestAPIConfig) {
    this.protocol = new AgentProtocol(tools);
    this.config = config;
  }

  async start(): Promise<string> {
    const host = this.config.host ?? "127.0.0.1";
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    if (!isLoopback && !this.config.authToken) {
      throw new Error("authToken is required when REST API listens on a non-loopback host");
    }

    this.server = Fastify({
      logger: { level: "warn" },
      bodyLimit: 1024 * 1024,
    });

    if (this.config.authToken) {
      this.server.addHook("onRequest", async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${this.config.authToken}`) {
          return reply.code(401).send({ success: false, error: "Unauthorized" });
        }
      });
    }

    // Health endpoint
    this.server.get("/health", async (_request, reply) => {
      const health = this.config.healthCheck
        ? await this.config.healthCheck()
        : { status: "degraded", checks: {}, details: "No health checker configured" };
      const status = (health as { status?: unknown }).status;
      if (status === "unhealthy" || status === "error") reply.code(503);
      return { ...(health as Record<string, unknown>), timestamp: new Date().toISOString() };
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
    }>("/tools/call", {
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1 },
            arguments: { type: "object" },
          },
        },
      },
    }, async (request: FastifyRequest, reply: FastifyReply) => {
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

    return this.server.listen({
      port: this.config.port,
      host,
    });
  }

  async stop(): Promise<void> {
    if (this.server) {
      await this.server.close();
    }
  }
}