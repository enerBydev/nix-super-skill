import { describe, it, expect, vi, afterEach } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHmSwitchTool,
  createHmGenerateTool,
  createHmNewsTool,
} from "../../../src/skills/nix-home-manager/tools/index.js";

// Create index file for home-manager tools

describe("nix-home-manager tools", () => {
  it("should create hm.switch tool", () => {
    const tool = createHmSwitchTool();
    expect(tool.name).toBe("nix.hm.switch");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should create hm.generate tool", () => {
    const tool = createHmGenerateTool();
    expect(tool.name).toBe("nix.hm.generate");
    expect(tool.parameters.required).toContain("outputDir");
    expect(tool.parameters.required).toContain("username");
  });

  it("should create hm.news tool", () => {
    const tool = createHmNewsTool();
    expect(tool.name).toBe("nix.hm.news");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should generate home config successfully", async () => {
    const tool = createHmGenerateTool();
    const result = await tool.execute({
      outputDir: "/tmp/test-home",
      username: "alice",
      packages: ["firefox", "vim"],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.filePath).toContain("home.nix");
      expect(result.data.content).toContain("alice");
      expect(result.data.content).toContain("firefox");
    }
  });
});

describe("home-manager tool behavior", () => {
  let tempDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  });

  async function temp(): Promise<string> {
    tempDir = await mkdtemp(join(tmpdir(), "hm-tools-"));
    return tempDir;
  }

  it("includes dotfile symlinks in generated Home Manager config", async () => {
    const outputDir = await temp();
    const result = await createHmGenerateTool().execute({
      outputDir,
      username: "bob",
      packages: ["git"],
      dotfilesDir: "/home/bob/dotfiles",
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.content).toContain('source = "/home/bob/dotfiles"');
      expect(result.data.content).toContain("home.fileMatches");
      expect(result.data.content).toContain('programs.git.userName = "bob"');
    }
  });

  it("escapes user strings in generated Home Manager config", async () => {
    const outputDir = await temp();
    const username = 'alice"; evil = true; x = "';
    const dotfilesDir = '"/tmp/dot"; evil2 = true; y = "';
    const result = await createHmGenerateTool().execute({ outputDir, username, dotfilesDir });

    expect(result.success).toBe(true);
    if (result.success) {
      const content = result.data.content as string;
      expect(content).toContain('home.username = "alice\\"; evil = true; x = \\"";');
      expect(content).toContain('source = "\\"/tmp/dot\\"; evil2 = true; y = \\"";');
      expect(content).toContain('programs.git.userEmail = "alice\\"; evil = true; x = \\"@example.com";');
      expect(content.split("\n").filter((line) => /^\s*evil2?\s*=/.test(line))).toEqual([]);
    }
  });

  it("rejects package names that are not Nix attribute paths", async () => {
    const outputDir = await temp();
    const result = await createHmGenerateTool().execute({
      outputDir,
      username: "bob",
      packages: ['x"; evil = true; #', ""],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("packages must be Nix attribute paths");
      expect(result.metadata).toEqual({ username: "bob", outputDir });
    }
  });

  it("returns a structured error when the output path cannot be created", async () => {
    const dir = await temp();
    const blocker = join(dir, "not-a-dir");
    await writeFile(blocker, "file");

    const result = await createHmGenerateTool().execute({ outputDir: blocker, username: "carol" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeTruthy();
      expect(result.metadata).toEqual({ username: "carol", outputDir: blocker });
    }
  });

  it("refuses to write home.nix through a symlink", async () => {
    const outputDir = await temp();
    const outsideDir = await mkdtemp(join(tmpdir(), "hm-outside-"));
    const outsideFile = join(outsideDir, "target.nix");
    await writeFile(outsideFile, "original");
    await symlink(outsideFile, join(outputDir, "home.nix"));

    try {
      const result = await createHmGenerateTool().execute({ outputDir, username: "dave" });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("symlink");
        expect(result.metadata).toEqual({ username: "dave", outputDir });
      }
      expect(await readFile(outsideFile, "utf8")).toBe("original");
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("reads Home Manager news from the profile when present", async () => {
    const home = await temp();
    const newsDir = join(home, ".nix-profile", "share", "doc", "nixpkgs", "manual", "home-manager");
    await mkdir(newsDir, { recursive: true });
    await writeFile(join(newsDir, "news.md"), "# News\n\n- release 24.11 notes\n");
    vi.stubEnv("HOME", home);

    const result = await createHmNewsTool().execute({ channel: "release-24.11" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ channel: "release-24.11", message: "Home Manager news retrieved" });
      expect(result.data.news).toContain("release 24.11 notes");
    }
  });

  it("falls back to the release URL when no local news file exists", async () => {
    const home = await temp();
    vi.stubEnv("HOME", home);

    const result = await createHmNewsTool().execute({});
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.channel).toBe("release-24.11");
      expect(result.data.message).toBe("Using fallback news URL");
      expect(result.data.news).toContain("github.com/nix-community/home-manager/releases");
    }
  });

  it("reports the exit code when home-manager rejects a switch", async () => {
    const binDir = await temp();
    const script = "#!/bin/sh\necho 'switch rejected' >&2\nexit 3\n";
    await writeFile(join(binDir, "home-manager"), script);
    await chmod(join(binDir, "home-manager"), 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env["PATH"] ?? ""}`);

    const result = await createHmSwitchTool().execute({ config: "/tmp/home.nix" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("switch rejected");
      expect(result.metadata).toMatchObject({ action: "switch", exitCode: 3 });
    }
  });
});