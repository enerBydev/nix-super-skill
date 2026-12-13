import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../../../src/cli.js";

let tempDir: string;
let home: string;
let project: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "cli-install-"));
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  vi.spyOn(process, "cwd").mockReturnValue(project);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

describe("install command", () => {
  it("is documented in help output", async () => {
    const output: string[] = [];
    vi.mocked(console.log).mockImplementation((line: unknown) => {
      output.push(String(line));
    });
    await main(["help"]);
    expect(output.join("\n")).toContain("install [options]");
  });

  it("rejects an invalid host", async () => {
    await expect(main(["install", "--host", "vim"])).rejects.toThrow("--host requires one of");
  });
});
