// Generic REST API Server

import Fastify, {
  FastifyInstance,
  FastifyRequest,
  FastifyReply,
} from "fastify";
import { AgentProtocol } from "../../core/agent-protocol.js";
import { Tool } from "../../core/types.js";
import { ToolResult } from "../../core/types.js";

export type RestToolAccess = "read-only" | "read-write" | "admin";

export interface RestAPIConfig {
  port: number;
  host?: string;
  authToken?: string;
  healthCheck?: () => Promise<unknown>;
  toolAccess?: RestToolAccess;
  rateLimit?: { max: number; windowMs: number };
  maxConcurrent?: number;
}

const READ_ONLY_TOOLS = new Set([
  "nix.eval", "nix.search", "nix.option", "nix.doctor",
  "nix.flake.show", "nix.flake.check", "nix.flake.template",
  "nix.knowledge.query", "nix.knowledge.graph", "nix.knowledge.example",
  "nix.pipeline.list", "nix.nixos.option", "nix.hm.news",
]);
const HIGH_RISK_TOOLS = new Set([
  "nix.run", "nix.gc", "nix.nixos.rebuild", "nix.hm.switch",
  "nix.flake.update", "nix.devenv.up", "nix.devenv.shell",
]);

export class RestAPI {
  private protocol: AgentProtocol;
  private config: RestAPIConfig;
  private server: FastifyInstance | null = null;
  private activeToolCalls = 0;
  private rateBuckets = new Map<string, { count: number; resetAt: number }>();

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

    this.server.addHook("onRequest", async (request, reply) => {
      const { max, windowMs } = this.config.rateLimit ?? { max: 60, windowMs: 60_000 };
      const now = Date.now();
      const key = request.ip;
      const bucket = this.rateBuckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        this.rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
        return;
      }
      if (bucket.count >= max) {
        const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
        return reply.code(429).headers({ "retry-after": String(retryAfter) }).send({
          success: false,
          error: "Rate limit exceeded",
        });
      }
      bucket.count++;
      reply.headers({
        "x-ratelimit-limit": String(max),
        "x-ratelimit-remaining": String(Math.max(0, max - bucket.count)),
      });
    });

    if (this.config.authToken) {
      this.server.addHook("onRequest", async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${this.config.authToken}`) {
          return reply.code(401).send({ success: false, error: "Unauthorized" });
        }
      });
    }

    this.server.get("/health", async (_request, reply) => {
      const health = this.config.healthCheck
        ? await this.config.healthCheck()
        : { status: "degraded", checks: {}, details: "No health checker configured" };
      const status = (health as { status?: unknown }).status;
      if (status === "unhealthy" || status === "error") reply.code(503);
      return { ...(health as Record<string, unknown>), timestamp: new Date().toISOString() };
    });

    this.server.get("/tools", async () => {
      return {
        tools: this.protocol.listTools().filter((tool) => this.isToolAllowed(tool.name)),
      };
    });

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
      if (!this.isToolAllowed(name)) {
        return reply.code(403).send({
          success: false,
          error: `Tool access denied: ${name}`,
          code: "TOOL_ACCESS_DENIED",
        });
      }

      const maxConcurrent = this.config.maxConcurrent ?? 4;
      if (this.activeToolCalls >= maxConcurrent) {
        return reply.code(503).headers({ "retry-after": "1" }).send({
          success: false,
          error: "Too many concurrent tool calls",
        });
      }

      this.activeToolCalls++;
      try {
        const result: ToolResult = await this.protocol.callTool(name, args ?? {});
        if (result.success) {
          return reply.send({ success: true, data: result.data });
        }
        return reply.status(400).send({ success: false, error: result.error });
      } finally {
        this.activeToolCalls--;
      }
    });

    this.server.get("/resources", async () => {
      return {
        resources: this.protocol.listResources(),
      };
    });

    this.server.get<{ Params: { uri: string } }>(
      "/resources/:uri",
      async (request: FastifyRequest<{ Params: { uri: string } }>) => {
        return this.protocol.readResource(request.params.uri);
      }
    );

    this.server.get("/prompts", async () => {
      return {
        prompts: this.protocol.listPrompts(),
      };
    });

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
    this.rateBuckets.clear();
    if (this.server) await this.server.close();
  }

  private isToolAllowed(name: string): boolean {
    const access = this.config.toolAccess ?? "read-write";
    if (access === "admin") return true;
    if (access === "read-only") return READ_ONLY_TOOLS.has(name);
    return !HIGH_RISK_TOOLS.has(name);
  }
}
