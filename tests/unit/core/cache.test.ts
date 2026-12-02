import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileCache } from "../../../src/core/cache.js";

describe("FileCache", () => {
  let home: string;
  let previousHome: string | undefined;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "file-cache-home-"));
    previousHome = process.env.HOME;
    process.env.HOME = home;
    vi.useRealTimers();
  });

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    await rm(home, { recursive: true, force: true });
    vi.useRealTimers();
  });

  it("sets, gets, and reloads values from disk", async () => {
    const first = new FileCache<{ answer: number }>("test-cache", "1h", "1MB");
    await first.init();
    await first.set("answer", { answer: 42 });

    const second = new FileCache<{ answer: number }>("test-cache", "1h", "1MB");
    await second.init();
    expect(await second.get("answer")).toEqual({ answer: 42 });
  });

  it("expires entries after their TTL", async () => {
    vi.useFakeTimers();
    const cache = new FileCache<string>("ttl-cache", "1s", "1MB");
    await cache.init();
    await cache.set("short", "lived");
    vi.advanceTimersByTime(1500);
    expect(await cache.get("short")).toBeNull();
  });

  it("deletes oldest entries when exceeding the size limit", async () => {
    const cache = new FileCache<string>("size-cache", "1h", "1KB");
    await cache.init();
    await cache.set("first", "x".repeat(700));
    await cache.set("second", "y".repeat(700));
    expect(await cache.get("first")).toBeNull();
    expect(await cache.get("second")).toBe("y".repeat(700));
  });

  it("deletes individual keys and clears all files", async () => {
    const cache = new FileCache<string>("clear-cache", "1h", "1MB");
    await cache.init();
    await cache.set("one", "1");
    await cache.set("two", "2");
    await cache.delete("one");
    expect(await cache.get("one")).toBeNull();

    const cacheDir = join(home, ".cache", "nix-super-skill", "clear-cache");
    expect((await readdir(cacheDir)).length).toBeGreaterThan(0);
    await cache.clear();
    expect(await readdir(cacheDir)).toHaveLength(0);
  });
});
