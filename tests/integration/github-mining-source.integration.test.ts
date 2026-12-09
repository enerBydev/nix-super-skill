import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GitHubSourceMiner } from "../../src/mining/github-source.js";
import { loadSourceSync } from "../../src/mining/source-sync.js";

type Route = (request: IncomingMessage, response: ServerResponse) => void;

let server: Server;
let baseUrl: string;
let cacheDir: string;
let requests: Array<{ url: string; authorization?: string }>;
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

beforeEach(async () => {
  requests = [];
  routes = {};
  cacheDir = await mkdtemp(join(tmpdir(), "github-mining-"));
  server = createServer((request, response) => {
    requests.push({ url: request.url ?? "", authorization: request.headers.authorization });
    const route = routes[request.url ?? ""];
    if (route) route(request, response);
    else json(response, 404, { message: "not found" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local server has no TCP address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  const closed = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  server.closeAllConnections();
  await closed;
  await rm(cacheDir, { recursive: true, force: true });
});

function miner(paths: string[], githubToken?: string) {
  return new GitHubSourceMiner({
    repositories: [{ owner: "o", repo: "r", paths }],
    cacheDir,
    githubToken,
    apiBaseUrl: baseUrl,
    now,
  });
}

describe("GitHubSourceMiner against a controlled HTTP service", () => {
  it("indexes allowlisted files with immutable provenance and skips unchanged content", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide\n\nUse flakes."));
    routes["/repos/o/r/contents/flake.nix?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("flake.nix", "{ outputs = { self }: { }; }"));

    const first = await miner(["docs/a.md", "flake.nix"], "test-token").syncAll();
    expect(first[0]).toMatchObject({ success: true, partial: false, documentsIndexed: 2, skipped: 0 });

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    expect(state?.revision).toBe("revision1");
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(requests.every((request) => request.authorization === "Bearer test-token")).toBe(true);
    expect(await readdir(join(cacheDir, "github", "o", "r", "documents"))).toHaveLength(2);

    const second = await miner(["docs/a.md", "flake.nix"], "test-token").syncAll();
    expect(second[0]).toMatchObject({ success: true, documentsIndexed: 0, documentsUnchanged: 2, documentsRemoved: 0 });
  });

  it("carries the source path and explicit package metadata into mined documents", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/flake.nix?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("flake.nix", "{ outputs = { self }: { }; }"));

    const [result] = await new GitHubSourceMiner({
      repositories: [{ owner: "o", repo: "r", paths: ["flake.nix"], packages: ["postgresql", "postgresql"] }],
      cacheDir,
      apiBaseUrl: baseUrl,
      now,
    }).syncAll();
    expect(result).toMatchObject({ success: true, documentsIndexed: 1 });

    const [file] = await readdir(join(cacheDir, "github", "o", "r", "documents"));
    const document = JSON.parse(await readFile(join(cacheDir, "github", "o", "r", "documents", file!), "utf8"));
    expect(document.provenance).toMatchObject({
      sourceType: "github",
      path: "flake.nix",
      revision: "revision1",
      sourceIdentity: "github:o/r/flake.nix",
    });
    expect(document.metadata).toEqual({ packages: ["postgresql"] });
  });

  it("keeps identity stable when the revision changes with identical content", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide"));

    const first = await miner(["docs/a.md"]).syncAll();
    expect(first[0]).toMatchObject({ success: true, documentsIndexed: 1, documentsUnchanged: 0 });

    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision2" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision2"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide"));

    const second = await miner(["docs/a.md"]).syncAll();
    expect(second[0]).toMatchObject({ success: true, documentsIndexed: 0, documentsUnchanged: 1, documentsRemoved: 0 });

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    expect(state?.revision).toBe("revision2");
    expect(Object.keys(state?.items ?? {})).toHaveLength(1);
    expect(Object.values(state?.items ?? {})[0]?.revision).toBe("revision2");
    expect(Object.values(state?.items ?? {}).some((item) => item.removedAt)).toBe(false);
    expect(await readdir(join(cacheDir, "github", "o", "r", "documents"))).toHaveLength(1);
  });

  it("marks the same path as updated when its content changes", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide v1"));

    await miner(["docs/a.md"]).syncAll();

    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision2" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision2"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide v2"));

    const [second] = await miner(["docs/a.md"]).syncAll();
    expect(second).toMatchObject({ success: true, documentsIndexed: 1, documentsUnchanged: 0, documentsRemoved: 0 });

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    expect(Object.keys(state?.items ?? {})).toHaveLength(1);
    expect(Object.values(state?.items ?? {})[0]?.revision).toBe("revision2");
    expect(await readdir(join(cacheDir, "github", "o", "r", "documents"))).toHaveLength(1);
  });

  it("rejects unsafe paths before making a request", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# Guide"));

    const [result] = await miner(["../secret.md", "docs/a.md"]).syncAll();
    expect(result).toMatchObject({ success: true, partial: true, documentsIndexed: 1, skipped: 1 });
    expect(result.errors.join(" ")).toContain("unsafe");
    expect(requests.some((request) => request.url.includes("secret"))).toBe(false);
  });

  it("skips secret-shaped content and writes no document", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/leak.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("leak.md", "ghp_abcdefghijklmnopqrstuvwxyz0123456789"));

    const [result] = await miner(["leak.md"]).syncAll();
    expect(result).toMatchObject({ success: false, partial: true, documentsIndexed: 0, skipped: 1 });
    expect(result.errors.join(" ")).toContain("GitHub token");
    await expect(readdir(join(cacheDir, "github", "o", "r", "documents"))).rejects.toThrow();
  });

  it("keeps indexing other files when one GitHub request fails", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/good.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("good.md", "# Good"));
    routes["/repos/o/r/contents/bad.md?ref=revision1"] = (_request, response) => json(response, 500, { message: "boom" });

    const [result] = await miner(["bad.md", "good.md"]).syncAll();
    expect(result).toMatchObject({ success: true, partial: true, documentsIndexed: 1 });
    expect(result.errors.join(" ")).toContain("GitHub API 500");
  });

  it("does not tombstone files when a later enumeration is incomplete", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# A"));
    routes["/repos/o/r/contents/docs/b.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/b.md", "# B"));

    const [first] = await miner(["docs/a.md", "docs/b.md"]).syncAll();
    expect(first).toMatchObject({ success: true, partial: false, documentsIndexed: 2, documentsRemoved: 0 });

    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision2" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision2"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# A changed"));
    routes["/repos/o/r/contents/docs/b.md?ref=revision2"] = (_request, response) =>
      json(response, 500, { message: "boom" });

    const [second] = await miner(["docs/a.md", "docs/b.md"]).syncAll();
    expect(second).toMatchObject({ success: true, partial: true, documentsIndexed: 1, documentsRemoved: 0 });
    expect(second.errors.join(" ")).toContain("GitHub API 500");

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    const items = Object.values(state?.items ?? {});
    // Identity is stable per path: the updated path refreshes in place to revision2,
    // the failed path keeps revision1, and neither is tombstoned on a partial run.
    expect(items).toHaveLength(2);
    expect(items.every((item) => !item.removedAt)).toBe(true);
    expect(items.filter((item) => item.revision === "revision2")).toHaveLength(1);
    expect(items.filter((item) => item.revision === "revision1")).toHaveLength(1);
  });

  it("preserves prior items when every content request fails", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# A"));
    routes["/repos/o/r/contents/docs/b.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/b.md", "# B"));
    await miner(["docs/a.md", "docs/b.md"]).syncAll();

    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision2" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision2"] = (_request, response) =>
      json(response, 500, { message: "boom" });
    routes["/repos/o/r/contents/docs/b.md?ref=revision2"] = (_request, response) =>
      json(response, 500, { message: "boom" });

    const [second] = await miner(["docs/a.md", "docs/b.md"]).syncAll();
    expect(second).toMatchObject({ success: false, partial: true, documentsIndexed: 0, documentsRemoved: 0 });

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    expect(Object.keys(state?.items ?? {})).toHaveLength(2);
    expect(Object.values(state?.items ?? {}).every((item) => !item.removedAt && item.revision === "revision1")).toBe(true);
  });

  it("records a removed file as a tombstone instead of deleting history", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/docs/a.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/a.md", "# A"));
    routes["/repos/o/r/contents/docs/b.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("docs/b.md", "# B"));

    await miner(["docs/a.md", "docs/b.md"]).syncAll();
    const [second] = await miner(["docs/a.md"]).syncAll();
    expect(second).toMatchObject({ success: true, documentsRemoved: 1 });

    const state = await loadSourceSync(join(cacheDir, "github", "o", "r", "source-sync.json"));
    const removed = Object.values(state?.items ?? {}).find((item) => item.removedAt);
    expect(removed).toBeDefined();
    const stored = JSON.parse(await readFile(join(cacheDir, "github", "o", "r", "source-sync.json"), "utf8"));
    expect(stored.items[removed!.id].contentHash).toBe(removed!.contentHash);
  });
});
