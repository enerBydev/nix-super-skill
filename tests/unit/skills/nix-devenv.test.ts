import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

  it("should generate devenv.yaml successfully", async () => {
    const tool = createDevenvGenerateTool();
    const result = await tool.execute({
      projectDir: "/tmp/test",
      language: "rust",
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.path).toBe("/tmp/test/devenv.yaml");
      expect(result.data.content).toContain("rust");
    }
  });
});

describe("nix-devenv executor argument construction", () => {
  const executor = { run: vi.fn().mockResolvedValue(successResult("ok")) };

  it("builds devenv up arguments for detached service startup", async () => {
    const tool = createDevenvUpTool(executor as any);
    await tool.execute({ projectDir: "/work/project", detached: true, services: ["postgres", "redis"] });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["up", "--detach", "--service", "postgres", "--service", "redis"],
      { cwd: "/work/project" },
    );

    await tool.execute({ projectDir: "/work/project" });
    expect(executor.run).toHaveBeenLastCalledWith("nixpkgs#devenv", ["up"], { cwd: "/work/project" });
  });

  it("builds devenv shell arguments with an optional command", async () => {
    const tool = createDevenvShellTool(executor as any);
    await tool.execute({ projectDir: "/work/project", command: ["bash", "-lc", "npm test"] });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["shell", "--", "bash", "-lc", "npm test"],
      { cwd: "/work/project" },
    );

    await tool.execute({ projectDir: "/work/project", command: [] });
    expect(executor.run).toHaveBeenLastCalledWith("nixpkgs#devenv", ["shell"], { cwd: "/work/project" });
  });

  it("builds devenv export arguments for each format", async () => {
    const tool = createDevenvExportTool(executor as any);
    await tool.execute({ projectDir: "/work/project", format: "github-actions", output: "/tmp/ci.yml" });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["export", "--format", "github-actions", "--output", "/tmp/ci.yml"],
      { cwd: "/work/project" },
    );

    await tool.execute({ projectDir: "/work/project" });
    expect(executor.run).toHaveBeenLastCalledWith(
      "nixpkgs#devenv",
      ["export", "--format", "docker-compose"],
      { cwd: "/work/project" },
    );
  });

  it("propagates executor failures unchanged", async () => {
    const failing = { run: vi.fn().mockResolvedValue({ success: false, error: "devenv missing" }) };
    expect(await createDevenvUpTool(failing as any).execute({ projectDir: "/work/project" }))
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