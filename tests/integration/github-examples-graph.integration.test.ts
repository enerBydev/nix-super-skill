import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitHubSourceMiner } from "../../src/mining/github-source.js";
import { EmbeddingRebuild } from "../../src/updaters/embedding-rebuild.js";
import { KnowledgeGraph } from "../../src/core/knowledge-graph.js";
import { VectorStore } from "../../src/core/vector-store.js";
import { GraphDB } from "../../src/core/graph-db.js";

type Route = (request: IncomingMessage, response: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let cacheDir: string;
let graphDb: GraphDB;
let knowledgeGraph: KnowledgeGraph;
let routes: Record<string, Route>;

const now = () => new Date("2026-01-01T00:00:00.000Z");

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

function fileBody(path: string, content: string) {
  return {
    type: "file",
    path,
    sha: "blob-sha",
    size: Buffer.byteLength(content),
    encoding: "base64",
    content: Buffer.from(content).toString("base64"),
  };
}

function githubMiner(repository: { owner: string; repo: string; paths: string[]; packages?: string[] }) {
  return new GitHubSourceMiner({
    repositories: [repository],
    cacheDir,
    apiBaseUrl: baseUrl,
    now,
  });
}

async function writeNixpkgsPackageDocument(): Promise<void> {
  const directory = join(cacheDir, "nixpkgs", "nixos-unstable", "documents");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "package.json"), JSON.stringify({
    id: "nixpkgs-postgresql",
    title: "nixpkgs:postgresql",
    content: "# postgresql\n- name: postgresql\n",
    mimeType: "text/markdown",
    provenance: {
      sourceType: "nixpkgs",
      sourceUrl: "https://github.com/NixOS/nixpkgs/blob/nixrev/pkgs/servers/sql/postgresql/default.nix",
      sourceIdentity: "nixpkgs:nixos-unstable/postgresql",
      revision: "nixrev",
      fetchedAt: "2026-01-01T00:00:00.000Z",
    },
    metadata: { packageName: "postgresql", attributePath: "postgresql" },
    contentHash: "package-hash",
    chunks: [{
      id: "package-chunk",
      documentId: "nixpkgs-postgresql",
      ordinal: 0,
      text: "PostgreSQL relational database metadata",
      contentHash: "package-chunk-hash",
    }],
  }));
}

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "github-examples-graph-"));
  routes = {};
  server = createServer((request, response) => {
    const route = routes[request.url ?? ""];
    if (route) route(request, response);
    else json(response, 404, { message: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local server has no TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;

  graphDb = new GraphDB({ dataDir: cacheDir });
  knowledgeGraph = new KnowledgeGraph(
    new VectorStore({ dataDir: cacheDir, dimension: 768 }),
    graphDb,
    { model: "test-model", chunkSize: 512, chunkOverlap: 50, batchSize: 32 }
  );
});

afterEach(async () => {
  graphDb.close();
  const closed = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  server.closeAllConnections();
  await closed;
  await rm(cacheDir, { recursive: true, force: true });
});

describe("mined GitHub examples in the graph", () => {
  it("creates Example nodes with provenance and links only declared packages", async () => {
    routes["/repos/o/examples/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/examples/contents/examples/postgresql.nix?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("examples/postgresql.nix", "{ services.postgresql.enable = true; }"));
    routes["/repos/o/examples/contents/README.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("README.md", "# Examples\n\nThis repository demonstrates PostgreSQL."));

    await githubMiner({
      owner: "o",
      repo: "examples",
      paths: ["examples/postgresql.nix", "README.md"],
      packages: ["postgresql"],
    }).syncAll();
    await writeNixpkgsPackageDocument();

    const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir, batchSize: 32 });
    await expect(rebuild.rebuildAll()).resolves.toEqual({
      documentsIndexed: 3,
      chunksIndexed: 3,
      mining: { documentsIndexed: 3, chunksIndexed: 3 },
    });

    const examples = await knowledgeGraph.findExamples({ package: "postgresql", limit: 10 });
    expect(examples.success).toBe(true);
    if (!examples.success) return;
    // README prose is a pattern, not an example.
    expect(examples.data).toHaveLength(1);
    expect(examples.data[0]).toMatchObject({
      type: "example",
      content: "{ services.postgresql.enable = true; }",
      source: "https://github.com/o/examples/blob/revision1/examples/postgresql.nix",
      metadata: {
        revision: "revision1",
        path: "examples/postgresql.nix",
        language: "Nix",
        sourceUrl: "https://github.com/o/examples/blob/revision1/examples/postgresql.nix",
      },
    });

    const expanded = await graphDb.expand([examples.data[0]!.id], { depth: 1, relations: ["EXAMPLE_OF"] });
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toMatchObject({ label: "Package" });
    expect(expanded[0]?.properties["name"]).toBe("postgresql");

    expect(await knowledgeGraph.findExamples({ package: "postgresql", language: "Markdown" })).toMatchObject({
      success: true,
      data: [],
    });
  });

  it("does not invent EXAMPLE_OF links when package metadata is absent", async () => {
    routes["/repos/o/plain/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/plain/contents/examples/redis.nix?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("examples/redis.nix", "{ services.redis.enable = true; }"));

    await githubMiner({ owner: "o", repo: "plain", paths: ["examples/redis.nix"] }).syncAll();

    const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir, batchSize: 32 });
    await rebuild.rebuildAll();

    const [documentFile] = await readdir(join(cacheDir, "github", "o", "plain", "documents"));
    const document = JSON.parse(await readFile(join(cacheDir, "github", "o", "plain", "documents", documentFile!), "utf8")) as { id: string };

    expect(await graphDb.expand([`${document.id}#chunk-0`], { depth: 1, relations: ["EXAMPLE_OF"] })).toEqual([]);
    expect(await knowledgeGraph.findExamples({ package: "redis" })).toMatchObject({ success: true, data: [] });
  });

  it("does not create Package nodes or dangling edges for declared packages", async () => {
    routes["/repos/o/declared/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/declared/contents/examples/redis.nix?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("examples/redis.nix", "{ services.redis.enable = true; }"));

    await githubMiner({ owner: "o", repo: "declared", paths: ["examples/redis.nix"], packages: ["redis"] }).syncAll();

    const rebuild = new EmbeddingRebuild({ knowledgeGraph, cacheDir, batchSize: 32 });
    await rebuild.rebuildAll();

    const [documentFile] = await readdir(join(cacheDir, "github", "o", "declared", "documents"));
    const document = JSON.parse(await readFile(join(cacheDir, "github", "o", "declared", "documents", documentFile!), "utf8")) as { id: string };

    expect(graphDb.getStats()).toEqual({ nodes: 1, edges: 0 });
    expect(await graphDb.expand([`${document.id}#chunk-0`], { depth: 1, relations: ["EXAMPLE_OF"] })).toEqual([]);
    expect(await knowledgeGraph.findExamples({ package: "redis" })).toMatchObject({ success: true, data: [] });
  });
});
