import { mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UpdaterScheduler } from "../../../src/updaters/scheduler.js";
import {
  GITHUB_MINING_JOB,
  NIXPKGS_MINING_JOB,
  SourceMiningConfig,
  SourceMiningUpdater,
} from "../../../src/updaters/source-mining.js";

type Route = (request: IncomingMessage, response: ServerResponse) => void;

const now = () => new Date("2026-01-01T00:00:00.000Z");

const packages = {
  "pkgs.hello": {
    name: "hello",
    version: "2.12",
    description: "A program that prints a greeting",
    platforms: ["x86_64-linux"],
    maintainers: [],
  },
};

let cacheDir: string;
let scheduler: UpdaterScheduler;
let server: Server;
let baseUrl: string;
let routes: Record<string, Route>;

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

function updater(config: Omit<SourceMiningConfig, "cacheDir">): SourceMiningUpdater {
  return new SourceMiningUpdater({ cacheDir, now, ...config });
}

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), "source-mining-"));
  scheduler = new UpdaterScheduler();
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
});

afterEach(async () => {
  scheduler.stop();
  const closed = new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  server.closeAllConnections();
  await closed;
  await rm(cacheDir, { recursive: true, force: true });
});

describe("SourceMiningUpdater", () => {
  it("registers only the configured source jobs", () => {
    updater({}).registerJobs(scheduler);
    expect(scheduler.getAllJobStatuses()).toHaveLength(0);

    updater({
      nixpkgs: { channel: "nixos-unstable", revision: "rev1", search: async () => ({ success: true, data: packages }) },
    }).registerJobs(scheduler);
    expect(scheduler.getAllJobStatuses().map((job) => job.name)).toEqual([NIXPKGS_MINING_JOB]);
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)?.cronExpression).toBe("0 1 * * *");
  });

  it("runs nixpkgs mining through the scheduler and persists documents", async () => {
    updater({
      nixpkgs: { channel: "nixos-unstable", revision: "rev1", search: async () => ({ success: true, data: packages }) },
    }).registerJobs(scheduler);

    await scheduler.runJobNow(NIXPKGS_MINING_JOB);

    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)).toMatchObject({ runCount: 1, errorCount: 0 });
    expect(await readdir(join(cacheDir, "nixpkgs", "nixos-unstable", "documents"))).toHaveLength(1);
  });

  it("runs GitHub mining against an injected API endpoint", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/README.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("README.md", "# Read me"));

    updater({
      github: { repositories: [{ owner: "o", repo: "r", paths: ["README.md"] }], apiBaseUrl: baseUrl },
    }).registerJobs(scheduler);

    await scheduler.runJobNow(GITHUB_MINING_JOB);

    expect(scheduler.getJobStatus(GITHUB_MINING_JOB)).toMatchObject({ runCount: 1, errorCount: 0 });
    expect(await readdir(join(cacheDir, "github", "o", "r", "documents"))).toHaveLength(1);
  });

  it("retries a failed source with bounded backoff and records the error", async () => {
    let calls = 0;
    updater({
      nixpkgs: {
        channel: "nixos-unstable",
        revision: "rev1",
        maxRetries: 1,
        retryBackoffMs: 1,
        search: async () => {
          calls += 1;
          return { success: false, error: "nix search unavailable" };
        },
      },
    }).registerJobs(scheduler);

    await expect(scheduler.runJobNow(NIXPKGS_MINING_JOB)).rejects.toThrow("nix search unavailable");
    expect(calls).toBe(2);
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)).toMatchObject({ runCount: 2, errorCount: 2 });
  });

  it("skips an overlapping mining run instead of mining twice", async () => {
    let calls = 0;
    let release!: () => void;
    let searchStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      searchStarted = resolve;
    });
    updater({
      nixpkgs: {
        channel: "nixos-unstable",
        revision: "rev1",
        search: () => {
          calls += 1;
          return new Promise((resolve) => {
            release = () => resolve({ success: true, data: packages });
            searchStarted();
          });
        },
      },
    }).registerJobs(scheduler);

    const first = scheduler.runJobNow(NIXPKGS_MINING_JOB);
    await started;
    await scheduler.runJobNow(NIXPKGS_MINING_JOB);
    release();
    await first;

    expect(calls).toBe(1);
    expect(scheduler.getJobStatus(NIXPKGS_MINING_JOB)?.runCount).toBe(1);
  });

  it("keeps a partially successful GitHub run out of the retry path", async () => {
    routes["/repos/o/r/commits/main"] = (_request, response) => json(response, 200, { sha: "revision1" });
    routes["/repos/o/r/contents/good.md?ref=revision1"] = (_request, response) =>
      json(response, 200, fileBody("good.md", "# Good"));
    routes["/repos/o/r/contents/bad.md?ref=revision1"] = (_request, response) => json(response, 500, { message: "boom" });

    updater({
      github: { repositories: [{ owner: "o", repo: "r", paths: ["bad.md", "good.md"] }], apiBaseUrl: baseUrl },
    }).registerJobs(scheduler);

    await scheduler.runJobNow(GITHUB_MINING_JOB);
    expect(scheduler.getJobStatus(GITHUB_MINING_JOB)).toMatchObject({ runCount: 1, errorCount: 0 });
    expect(await readdir(join(cacheDir, "github", "o", "r", "documents"))).toHaveLength(1);
  });
});
