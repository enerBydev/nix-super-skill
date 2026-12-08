import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DocsSync } from "../../src/updaters/docs-sync.js";
import { WikiSync } from "../../src/updaters/wiki-sync.js";

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let tempDir: string;
let requests: string[];
let handler: Handler;

beforeEach(async () => {
  requests = [];
  tempDir = await mkdtemp(join(tmpdir(), "nix-resilience-"));
  handler = (_request, response) => {
    response.writeHead(404);
    response.end("not found");
  };
  server = createServer((request, response) => {
    requests.push(request.url ?? "");
    response.setHeader("connection", "close");
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local test server has no TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  server.closeAllConnections();
  await closed;
  await rm(tempDir, { recursive: true, force: true });
});

describe("updater resilience against a real local service", () => {
  it("records a docs outage, then recovers and persists the next successful artifact", async () => {
    let calls = 0;
    handler = (_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(500);
        response.end("temporary failure");
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<html><body><h1>NixOS</h1><p>Docs &amp; more</p></body></html>");
    };
    const sync = new DocsSync(
      [{ name: "local-docs", url: `${baseUrl}/manual`, type: "manual", updateInterval: "1d" }],
      tempDir
    );

    const failed = await sync.syncAll();
    expect(failed[0]).toMatchObject({ source: "local-docs", success: false, itemsIndexed: 0 });
    expect(failed[0]?.error).toContain("HTTP 500");

    const recovered = await sync.syncAll();
    expect(recovered[0]).toMatchObject({ source: "local-docs", success: true, itemsIndexed: 1 });

    const cached = JSON.parse(await readFile(join(tempDir, "docs", "local-docs.json"), "utf8")) as { content: string };
    expect(cached.content).toContain("NixOS");
    expect(cached.content).toContain("Docs & more");
    expect(requests).toHaveLength(2);
  });

  it("reports a permanent docs failure without writing an artifact", async () => {
    handler = (_request, response) => {
      response.writeHead(503);
      response.end("unavailable");
    };
    const sync = new DocsSync(
      [{ name: "down-docs", url: `${baseUrl}/down`, type: "manual", updateInterval: "1d" }],
      tempDir
    );

    const [result] = await sync.syncAll();
    expect(result).toMatchObject({ success: false, itemsIndexed: 0 });
    expect(result?.error).toContain("HTTP 503");
    await expect(readFile(join(tempDir, "docs", "down-docs.json"), "utf8")).rejects.toThrow();
  });

  it("recovers a rate-limited wiki page on the next run and keeps its cached content", async () => {
    let calls = 0;
    handler = (_request, response) => {
      calls += 1;
      if (calls === 1) {
        response.writeHead(429, { "retry-after": "1" });
        response.end("slow down");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ parse: { wikitext: { "*": "= Flakes =\nReproducible inputs" } } }));
    };
    const sync = new WikiSync(`${baseUrl}/w`, tempDir, ["Flakes"]);

    const failed = await sync.syncAll();
    expect(failed).toMatchObject({ success: false, pagesIndexed: 0 });

    const recovered = await sync.syncAll();
    expect(recovered).toMatchObject({ success: true, pagesIndexed: 1 });

    const page = JSON.parse(await readFile(join(tempDir, "wiki", "Flakes.json"), "utf8")) as { content: string };
    expect(page.content).toContain("Flakes");
    expect(page.content).toContain("Reproducible inputs");
    expect(requests[0]).toContain("action=parse");
    expect(requests[0]).toContain("page=Flakes");
  });
});
