import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDirenvGenerateTool, createDirenvStatusTool } from "../../../src/skills/nix-devenv/tools/index.js";

const generate = createDirenvGenerateTool();
const status = createDirenvStatusTool();

describe("nix.direnv.generate", () => {
  let dir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function project(): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "direnv-generate-"));
    return dir;
  }

  it("returns use flake by default and writes nothing", async () => {
    const projectDir = await project();
    const result = await generate.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ mode: "flake", content: "use flake\n", written: false });
      expect(result.data.message).toContain("direnv allow");
    }
    await expect(readFile(join(projectDir, ".envrc"), "utf8")).rejects.toThrow();
  });

  it("returns use devenv for mode devenv", async () => {
    const projectDir = await project();
    const result = await generate.execute({ projectDir, mode: "devenv" });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.content).toBe("use devenv\n");
  });

  it("rejects an unsupported mode and an empty projectDir", async () => {
    const projectDir = await project();
    expect(await generate.execute({ projectDir, mode: "nix" })).toMatchObject({
      success: false,
      error: expect.stringContaining("Unsupported mode"),
    });
    expect(await generate.execute({ projectDir: "  " })).toMatchObject({
      success: false,
      error: expect.stringContaining("projectDir"),
    });
  });

  it("writes .envrc when write is true and says allow is the user's call", async () => {
    const projectDir = await project();
    const result = await generate.execute({ projectDir, write: true });
    expect(result.success).toBe(true);
    expect(await readFile(join(projectDir, ".envrc"), "utf8")).toBe("use flake\n");
    if (result.success) {
      expect(result.data).toMatchObject({ written: true, path: join(projectDir, ".envrc") });
      expect(result.data.message).toContain("never runs `direnv allow`");
    }
  });

  it("creates a nested projectDir when writing", async () => {
    const root = await project();
    const projectDir = join(root, "nested", "project");
    const result = await generate.execute({ projectDir, mode: "devenv", write: true });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(await readFile(join(projectDir, ".envrc"), "utf8")).toBe("use devenv\n");
  });

  it("refuses to overwrite an existing .envrc without force", async () => {
    const projectDir = await project();
    await writeFile(join(projectDir, ".envrc"), "use flake # old\n");
    const result = await generate.execute({ projectDir, mode: "devenv", write: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("force: true");
    expect(await readFile(join(projectDir, ".envrc"), "utf8")).toBe("use flake # old\n");
  });

  it("force overwrites and keeps the old file as .envrc.bak", async () => {
    const projectDir = await project();
    await writeFile(join(projectDir, ".envrc"), "use flake # old\n");
    const result = await generate.execute({ projectDir, mode: "devenv", write: true, force: true });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(await readFile(join(projectDir, ".envrc"), "utf8")).toBe("use devenv\n");
    expect(await readFile(join(projectDir, ".envrc.bak"), "utf8")).toBe("use flake # old\n");
    if (result.success) expect(result.data.backup).toBe(join(projectDir, ".envrc.bak"));
  });

  it("refuses '..' path segments when writing", async () => {
    const projectDir = await project();
    // Not path.join: it would normalize the '..' away before the tool sees it.
    const result = await generate.execute({ projectDir: `${projectDir}/../escape`, write: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("'..'");
  });

  it("refuses a symlinked .envrc that points outside projectDir", async () => {
    const projectDir = await project();
    const outside = await mkdtemp(join(tmpdir(), "direnv-outside-"));
    try {
      await writeFile(join(outside, "target"), "outside\n");
      await symlink(join(outside, "target"), join(projectDir, ".envrc"));
      const result = await generate.execute({ projectDir, write: true });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain("symlink");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });
});

describe("nix.direnv.status", () => {
  let dir: string | undefined;
  let binDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (dir) await rm(dir, { recursive: true, force: true });
    if (binDir) await rm(binDir, { recursive: true, force: true });
    dir = undefined;
    binDir = undefined;
  });

  async function project(withEnvrc = true): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "direnv-status-"));
    if (withEnvrc) await writeFile(join(dir, ".envrc"), "use flake\n");
    return dir;
  }

  async function fakeDirenv(body: string): Promise<void> {
    binDir = await mkdtemp(join(tmpdir(), "direnv-bin-"));
    await writeFile(join(binDir, "direnv"), `#!/bin/sh\n${body}\n`);
    await chmod(join(binDir, "direnv"), 0o755);
    vi.stubEnv("PATH", `${binDir}:/usr/bin:/bin`);
  }

  it("returns installed:false with a hint instead of an error when direnv is missing", async () => {
    const projectDir = await project();
    binDir = await mkdtemp(join(tmpdir(), "direnv-empty-bin-"));
    vi.stubEnv("PATH", binDir);

    const result = await status.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ installed: false, version: null, envrcExists: true, allowed: null });
      expect(result.data.hint).toContain("nix-direnv");
      expect(result.data.hint).toContain("direnv allow");
    }
  });

  it("reports version, .envrc presence and an untrusted state from direnv status --json", async () => {
    const projectDir = await project();
    await fakeDirenv(`case "$1" in
  version) echo "2.34.0" ;;
  status)
    if [ "$2" = "--json" ]; then
      printf '{"state":{"foundRC":{"allowed":false}}}\\n'
    else
      echo "Found RC allowed false"
    fi ;;
esac`);

    const result = await status.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({
        installed: true,
        version: "2.34.0",
        envrcExists: true,
        allowed: false,
        allowedSource: "direnv status --json",
      });
      expect(result.data.hint).toContain("direnv allow");
    }
  });

  it("reports an allowed .envrc (numeric allowed from older direnv)", async () => {
    const projectDir = await project();
    await fakeDirenv(`case "$1" in
  version) echo "2.34.0" ;;
  status) printf '{"state":{"foundRC":{"allowed":1}}}\\n' ;;
esac`);

    const result = await status.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toMatchObject({ allowed: true, allowedSource: "direnv status --json" });
  });

  it("falls back to the text output when --json is unsupported", async () => {
    const projectDir = await project();
    await fakeDirenv(`case "$1" in
  version) echo "2.1.0" ;;
  status)
    if [ "$2" = "--json" ]; then exit 1; fi
    echo "Found RC allowed true" ;;
esac`);

    const result = await status.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toMatchObject({ allowed: true, allowedSource: "direnv status" });
  });

  it("reports a missing .envrc with a generate hint", async () => {
    const projectDir = await project(false);
    await fakeDirenv(`[ "$1" = version ] && echo "2.34.0"`);

    const result = await status.execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ installed: true, envrcExists: false, allowed: null });
      expect(result.data.hint).toContain("nix.direnv.generate");
    }
  });
});