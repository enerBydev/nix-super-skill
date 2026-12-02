import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { createDevenvGenerateTool } from "../../../src/skills/nix-devenv/tools/devenv-generate.js";

describe("devenv.generate", () => {
  let projectDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), "devenv-generate-"));
  });

  afterEach(async () => {
    await rm(projectDir, { recursive: true, force: true });
  });

  it("omits services and their environment when services is empty", async () => {
    const result = await createDevenvGenerateTool().execute({ projectDir, language: "rust", services: [] });
    expect(result.success).toBe(true);
    const config = parse(await readFile(join(projectDir, "devenv.yaml"), "utf8"));
    expect(config.languages.rust).toEqual({ version: "stable" });
    expect(config.packages).toEqual([]);
    expect(config.services).toEqual({});
    expect(config.env).toEqual({});
  });

  it("includes only requested services", async () => {
    const result = await createDevenvGenerateTool().execute({ projectDir, language: "python", services: ["postgresql"] });
    expect(result.success).toBe(true);
    const config = parse(await readFile(join(projectDir, "devenv.yaml"), "utf8"));
    expect(config.services).toEqual({ postgresql: {} });
    expect(config.packages).toEqual(["postgresql", "python312Packages.poetry"]);
    expect(config.env.DATABASE_URL).toContain("postgresql://");
    expect(config.env.REDIS_URL).toBeUndefined();
  });

  it("adds framework-specific packages and metadata", async () => {
    const result = await createDevenvGenerateTool().execute({
      projectDir,
      language: "python",
      framework: "fastapi",
      services: [],
    });
    expect(result.success).toBe(true);
    const config = parse(await readFile(join(projectDir, "devenv.yaml"), "utf8"));
    expect(config.packages).toEqual(expect.arrayContaining([
      "python312Packages.fastapi",
      "python312Packages.uvicorn",
      "python312Packages.poetry",
    ]));
    expect(config.env.FRAMEWORK).toBe("fastapi");
  });

  it("supports generic projects and rejects incompatible frameworks", async () => {
    const tool = createDevenvGenerateTool();
    expect((await tool.execute({ projectDir, language: "generic", services: [] })).success).toBe(true);
    expect((await tool.execute({ projectDir, language: "haskell" })).success).toBe(false);
    expect((await tool.execute({ projectDir, language: "rust", framework: "nextjs" })).success).toBe(false);
  });
});
