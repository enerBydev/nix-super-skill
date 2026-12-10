import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDevenvUpTool,
  createDevenvShellTool,
  createDevenvGenerateTool,
  createDevenvValidateTool,
  createDevenvExportTool,
} from "../../../src/skills/nix-devenv/tools/index.js";
import { successResult } from "../../../src/core/types.js";

// Create index file for devenv tools

describe("nix-devenv tools", () => {
  const mockExecutor = {
    run: async () => ({ success: true, data: "running" }),
  };

  it("should create devenv.up tool", () => {
    const tool = createDevenvUpTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.up");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.shell tool", () => {
    const tool = createDevenvShellTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.shell");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.generate tool", () => {
    const tool = createDevenvGenerateTool();
    expect(tool.name).toBe("nix.devenv.generate");
    expect(tool.parameters.required).toContain("projectDir");
    expect(tool.parameters.required).toContain("language");
  });

  it("should create devenv.validate tool", () => {
    const tool = createDevenvValidateTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.validate");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should create devenv.export tool", () => {
    const tool = createDevenvExportTool(mockExecutor as any);
    expect(tool.name).toBe("nix.devenv.export");
    expect(tool.parameters.required).toContain("projectDir");
  });

  it("should generate devenv.yaml and devenv.nix successfully", async () => {
    const projectDir = await mkdtemp(join(tmpdir(), "devenv-tool-"));
    try {
      const result = await createDevenvGenerateTool().execute({ projectDir, language: "rust" });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.path).toBe(join(projectDir, "devenv.yaml"));
        expect(result.data.nixPath).toBe(join(projectDir, "devenv.nix"));
        expect(result.data.nixContent).toContain("languages.rust.enable = true;");
      }
    } finally {
      await rm(projectDir, { recursive: true, force: true });
    }
  });
});

describe("nix-devenv executor argument construction", () => {
  let projectDir: string | undefined;

  afterEach(async () => {
    if (projectDir) await rm(projectDir, { recursive: true, force: true });
    projectDir = undefined;
  });

  async function project(withNix = true): Promise<string> {
    projectDir = await mkdtemp(join(tmpdir(), "devenv-project-"));
    await writeFile(join(projectDir, "devenv.yaml"), "version: 1\nlanguages:\n  rust: {}\n");
    if (withNix) await writeFile(join(projectDir, "devenv.nix"), "{ pkgs, ... }: { packages = [ pkgs.git ]; }\n");
    return projectDir;
  }

  it("builds devenv up arguments with positional process names", async () => {
    const executor = { run: vi.fn().mockResolvedValue(successResult("ok")) };
    const dir = await project();
    const tool = createDevenvUpTool(executor as any);

    await tool.execute({ projectDir: dir, detached: true, services: ["postgres", "redis"] });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["up", "--detach", "postgres", "redis"],
      { cwd: dir },
    );

    await tool.execute({ projectDir: dir });
    expect(executor.run).toHaveBeenLastCalledWith("nixpkgs#devenv", ["up"], { cwd: dir });
  });

  it("builds devenv shell arguments with an optional command", async () => {
    const executor = { run: vi.fn().mockResolvedValue(successResult("ok")) };
    const dir = await project();
    const tool = createDevenvShellTool(executor as any);

    await tool.execute({ projectDir: dir, command: ["bash", "-lc", "npm test"] });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["shell", "--", "bash", "-lc", "npm test"],
      { cwd: dir },
    );

    await tool.execute({ projectDir: dir, command: [] });
    expect(executor.run).toHaveBeenLastCalledWith("nixpkgs#devenv", ["shell"], { cwd: dir });
  });

  it("rejects up and shell without devenv.nix", async () => {
    const dir = await project(false);
    const executor = { run: vi.fn() };
    for (const tool of [createDevenvUpTool(executor as any), createDevenvShellTool(executor as any)]) {
      const result = await tool.execute({ projectDir: dir });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain("devenv.nix not found");
    }
    expect(executor.run).not.toHaveBeenCalled();
  });

  it("exports GitHub Actions and GitLab CI locally and rejects docker-compose", async () => {
    const dir = await project();
    const tool = createDevenvExportTool({} as any);

    const github = await tool.execute({ projectDir: dir, format: "github-actions" });
    expect(github.success).toBe(true);
    if (github.success) expect(github.data.content).toContain("devenv test");

    const gitlab = await tool.execute({ projectDir: dir, format: "gitlab-ci" });
    expect(gitlab.success).toBe(true);
    if (gitlab.success) expect(gitlab.data.content).toContain("devenv test");

    const compose = await tool.execute({ projectDir: dir, format: "docker-compose" });
    expect(compose.success).toBe(false);
    if (!compose.success) expect(compose.error).toContain("no Docker Compose export");
  });

  it("writes the exported CI configuration to the requested output file", async () => {
    const dir = await project();
    const output = join(dir, "ci", "devenv.yml");
    const result = await createDevenvExportTool({} as any).execute({ projectDir: dir, output });
    expect(result.success).toBe(true);
    expect(await readFile(output, "utf8")).toContain("devenv test");
  });

  it("propagates executor failures unchanged", async () => {
    const dir = await project();
    const failing = { run: vi.fn().mockResolvedValue({ success: false, error: "devenv missing" }) };
    expect(await createDevenvUpTool(failing as any).execute({ projectDir: dir }))
      .toEqual({ success: false, error: "devenv missing" });
  });
});

describe("nix.devenv.validate", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function projectWith(content: string | null): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "devenv-validate-"));
    if (content !== null) await writeFile(join(dir, "devenv.yaml"), content);
    return dir;
  }

  it("accepts a valid devenv configuration", async () => {
    const projectDir = await projectWith("version: 1\nlanguages:\n  rust: {}\npackages:\n  - cargo\nenv:\n  FOO: bar\n");
    const result = await createDevenvValidateTool({} as any).execute({ projectDir });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toMatchObject({ valid: true, path: join(projectDir, "devenv.yaml") });
  });

  it("reports unreadable and malformed files", async () => {
    const missing = await projectWith(null);
    const missingResult = await createDevenvValidateTool({} as any).execute({ projectDir: missing });
    expect(missingResult.success).toBe(false);

    const malformed = await projectWith("version: [\n");
    expect((await createDevenvValidateTool({} as any).execute({ projectDir: malformed })).success).toBe(false);
  });

  it("rejects non-object documents and wrong versions", async () => {
    const tool = createDevenvValidateTool({} as any);

    expect(await tool.execute({ projectDir: await projectWith("- just\n- a list\n") })).toMatchObject({
      success: false,
      error: expect.stringContaining("configuration object"),
    });
    expect(await tool.execute({ projectDir: await projectWith("version: 2\n") })).toMatchObject({
      success: false,
      error: expect.stringContaining("version must be 1"),
    });
  });

  it("rejects invalid section types", async () => {
    const tool = createDevenvValidateTool({} as any);

    expect(await tool.execute({ projectDir: await projectWith("version: 1\nlanguages: rust\n") })).toMatchObject({
      success: false,
      error: "languages must be an object",
    });
    expect(await tool.execute({ projectDir: await projectWith("version: 1\nservices: [postgres]\n") })).toMatchObject({
      success: false,
      error: "services must be an object",
    });
    expect(await tool.execute({ projectDir: await projectWith("version: 1\nenv: null\n") })).toMatchObject({
      success: false,
      error: "env must be an object",
    });
    expect(await tool.execute({ projectDir: await projectWith("version: 1\npackages: { cargo: true }\n") })).toMatchObject({
      success: false,
      error: "packages must be an array",
    });
  });
});