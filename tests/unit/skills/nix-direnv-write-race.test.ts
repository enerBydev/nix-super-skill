import { afterEach, describe, expect, it, vi } from "vitest";
import { constants } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Inject a filesystem change at the exact moment between validation and a
// write by wrapping fs.open. The hook runs once, right before the real open,
// so the pre-write symlink checks have already passed.
const race = vi.hoisted(() => ({
  hook: undefined as undefined | ((path: string, flags: number) => Promise<void>),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (path: Parameters<typeof actual.open>[0], flags: string | number, mode?: number) => {
      if (race.hook && typeof flags === "number") await race.hook(String(path), flags);
      return actual.open(path, flags, mode);
    },
  };
});

import { createDirenvGenerateTool } from "../../../src/skills/nix-devenv/tools/index.js";

const generate = createDirenvGenerateTool();

describe("nix.direnv.generate write races", () => {
  let dirs: string[] = [];

  afterEach(async () => {
    race.hook = undefined;
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    dirs = [];
  });

  async function setup(): Promise<{ root: string; projectDir: string; outside: string }> {
    const root = await mkdtemp(join(tmpdir(), "direnv-race-"));
    const outsideDir = await mkdtemp(join(tmpdir(), "direnv-race-outside-"));
    dirs.push(root, outsideDir);
    const projectDir = join(root, "project");
    await mkdir(projectDir);
    const outside = join(outsideDir, "target");
    await writeFile(outside, "outside\n");
    return { root, projectDir, outside };
  }

  // O_NOFOLLOW must protect the final overwrite: without it, the open follows
  // the swapped-in symlink and truncates the outside file.
  it("refuses a symlink swapped in after validation, before the force overwrite", async () => {
    const { projectDir, outside } = await setup();
    const envrc = join(projectDir, ".envrc");
    await writeFile(envrc, "use flake # old\n");

    race.hook = async (path, flags) => {
      if (path !== envrc || (flags & constants.O_TRUNC) === 0) return;
      race.hook = undefined;
      await unlink(path);
      await symlink(outside, path);
    };

    const result = await generate.execute({ projectDir, write: true, force: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("symlink");
    expect(await readFile(outside, "utf8")).toBe("outside\n");
  });

  // The .envrc.bak write must be O_NOFOLLOW too, and its error must name the
  // backup path, not .envrc.
  it("refuses a symlinked .envrc.bak introduced after validation and names it", async () => {
    const { projectDir, outside } = await setup();
    const envrc = join(projectDir, ".envrc");
    const backup = join(projectDir, ".envrc.bak");
    await writeFile(envrc, "use flake # old\n");

    race.hook = async (path, flags) => {
      if (path !== backup || (flags & constants.O_TRUNC) === 0) return;
      race.hook = undefined;
      await symlink(outside, path);
    };

    const result = await generate.execute({ projectDir, write: true, force: true });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("symlink");
      expect(result.error).toContain(".envrc.bak");
    }
    expect(await readFile(outside, "utf8")).toBe("outside\n");
    expect(await readFile(envrc, "utf8")).toBe("use flake # old\n");
  });

  // The project directory identity check must catch a directory swapped for a
  // symlink to another directory after validation.
  it("refuses a project directory swapped for a symlink before the identity check", async () => {
    const { root, projectDir } = await setup();
    const envrc = join(projectDir, ".envrc");
    await writeFile(envrc, "use flake # old\n");
    const moved = join(root, "project-moved");
    const other = join(root, "other");
    await mkdir(other);

    race.hook = async (path, flags) => {
      if (path !== projectDir || flags !== constants.O_RDONLY) return;
      race.hook = undefined;
      await rename(projectDir, moved);
      await symlink(other, projectDir);
    };

    const result = await generate.execute({ projectDir, write: true, force: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("identity");
    await expect(readFile(join(other, ".envrc"), "utf8")).rejects.toThrow();
  });
});