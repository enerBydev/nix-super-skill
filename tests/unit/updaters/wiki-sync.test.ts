import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WikiSync } from "../../../src/updaters/wiki-sync.js";

describe("WikiSync", () => {
  let cacheDir: string;

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "wiki-sync-"));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("fetches and stores pages through the official API path", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      parse: { wikitext: { "*": "Flake content" } },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const sync = new WikiSync("https://wiki.nixos.org/w", cacheDir, ["Flakes"]);
    const result = await sync.syncAll();
    expect(result).toMatchObject({ success: true, pagesIndexed: 1 });
    expect(fetchMock.mock.calls[0]![0]).toContain("https://wiki.nixos.org/w/api.php");
    expect(JSON.parse(await readFile(join(cacheDir, "wiki", "Flakes.json"), "utf8")).content).toBe("Flake content");
  });

  it("returns failure when no pages can be fetched", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("blocked", { status: 403 })));
    const sync = new WikiSync("https://wiki.nixos.org/w", cacheDir, ["Flakes"]);
    const result = await sync.syncAll();
    expect(result).toMatchObject({ success: false, pagesIndexed: 0 });
  });
});
