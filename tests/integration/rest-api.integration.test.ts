import { afterEach, describe, expect, it } from "vitest";
import { RestAPI } from "../../src/integrations/generic/rest-api.js";
import { successResult, Tool } from "../../src/core/types.js";

const echoTool: Tool = {
  name: "test.echo",
  description: "Echo input",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
  execute: async (params) => successResult(params),
};

function namedTool(name: string, execute: Tool["execute"] = async () => successResult(null)): Tool {
  return {
    name,
    description: name,
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute,
  };
}

describe("RestAPI", () => {
  const running: RestAPI[] = [];

  afterEach(async () => {
    await Promise.all(running.splice(0).map((server) => server.stop()));
  });

  async function start(server: RestAPI): Promise<string> {
    running.push(server);
    return server.start();
  }

  it("rejects non-loopback binds without authentication", async () => {
    const server = new RestAPI([], { port: 0, host: "0.0.0.0" });
    await expect(server.start()).rejects.toThrow("authToken is required");
  });

  it("requires the configured bearer token", async () => {
    const address = await start(new RestAPI([echoTool], {
      port: 0,
      authToken: "test-secret",
      healthCheck: async () => ({ status: "healthy", checks: {} }),
    }));

    const unauthorized = await fetch(`${address}/tools`);
    expect(unauthorized.status).toBe(401);

    const authorized = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
      body: JSON.stringify({ name: "test.echo", arguments: { value: 42 } }),
    });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual({ success: true, data: { value: 42 } });
  });

  it("validates tool call bodies", async () => {
    const address = await start(new RestAPI([echoTool], { port: 0 }));
    const response = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ arguments: {} }),
    });
    expect(response.status).toBe(400);
  });

  it("returns unhealthy readiness with HTTP 503", async () => {
    const address = await start(new RestAPI([], {
      port: 0,
      healthCheck: async () => ({ status: "unhealthy", checks: {} }),
    }));
    const response = await fetch(`${address}/health`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "unhealthy" });
  });

  it("enforces per-category tool authorization", async () => {
    const tools = [namedTool("nix.eval"), namedTool("nix.run")];
    const address = await start(new RestAPI(tools, { port: 0, toolAccess: "read-only" }));

    const listed = await (await fetch(`${address}/tools`)).json();
    expect(listed.tools.map((tool: { name: string }) => tool.name)).toEqual(["nix.eval"]);

    const denied = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nix.run", arguments: {} }),
    });
    expect(denied.status).toBe(403);

    const allowed = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nix.eval", arguments: {} }),
    });
    expect(allowed.status).toBe(200);
  });

  it("limits requests per client", async () => {
    const address = await start(new RestAPI([], {
      port: 0,
      rateLimit: { max: 2, windowMs: 60_000 },
    }));
    expect((await fetch(`${address}/tools`)).status).toBe(200);
    expect((await fetch(`${address}/tools`)).status).toBe(200);
    expect((await fetch(`${address}/tools`)).status).toBe(429);
  });

  it("limits concurrent tool calls", async () => {
    let release!: () => void;
    let started!: () => void;
    const callStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const slowTool = namedTool("test.slow", () => new Promise((resolve) => {
      started();
      release = () => resolve(successResult(null));
    }));
    const address = await start(new RestAPI([slowTool], { port: 0, maxConcurrent: 1 }));
    const first = fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "test.slow", arguments: {} }),
    });
    // The first call must already hold a concurrency slot before the second starts.
    await callStarted;
    const second = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "test.slow", arguments: {} }),
    });
    expect(second.status).toBe(503);
    release();
    expect((await first).status).toBe(200);
  });

  it("returns tool failures as HTTP 400 with the tool error", async () => {
    const failing = namedTool("test.fail", async () => ({ success: false, error: "tool exploded" }));
    const address = await start(new RestAPI([failing], { port: 0 }));

    const response = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "test.fail", arguments: {} }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ success: false, error: "tool exploded" });
  });

  it("serves empty resource and prompt collections and rejects unknown entries", async () => {
    const address = await start(new RestAPI([], { port: 0 }));

    expect(await (await fetch(`${address}/resources`)).json()).toEqual({ resources: [] });
    expect(await (await fetch(`${address}/prompts`)).json()).toEqual({ prompts: [] });

    const missingResource = await fetch(`${address}/resources/${encodeURIComponent("nix://missing")}`);
    expect(missingResource.status).toBe(500);
    expect(await missingResource.json()).toMatchObject({ message: "Resource not found: nix://missing" });

    const missingPrompt = await fetch(`${address}/prompts/missing`);
    expect(missingPrompt.status).toBe(500);
    expect(await missingPrompt.json()).toMatchObject({ message: "Prompt not found: missing" });
  });

  it("reports a degraded health status when no checker is configured", async () => {
    const address = await start(new RestAPI([], { port: 0 }));
    const response = await fetch(`${address}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      status: "degraded",
      details: "No health checker configured",
    });
  });

  it("allows every tool in admin mode, including high-risk ones", async () => {
    const tools = [namedTool("nix.gc"), namedTool("nix.run")];
    const address = await start(new RestAPI(tools, { port: 0, toolAccess: "admin" }));

    expect((await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nix.gc", arguments: {} }),
    })).status).toBe(200);
    expect((await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nix.run", arguments: {} }),
    })).status).toBe(200);
  });

  it("blocks high-risk tools in the default read-write mode", async () => {
    const address = await start(new RestAPI([namedTool("nix.devenv.up")], { port: 0 }));
    const response = await fetch(`${address}/tools/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "nix.devenv.up", arguments: {} }),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "TOOL_ACCESS_DENIED" });
  });
});
