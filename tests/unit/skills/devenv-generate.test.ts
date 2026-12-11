import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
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

  it("keeps devenv.yaml minimal and omits services when services is empty", async () => {
    const result = await createDevenvGenerateTool().execute({ projectDir, language: "rust", services: [] });
    expect(result.success).toBe(true);
    expect(parse(await readFile(join(projectDir, "devenv.yaml"), "utf8"))).toEqual({ version: 1 });
    const devenvNix = await readFile(join(projectDir, "devenv.nix"), "utf8");
    expect(devenvNix).toContain("languages.rust.enable = true;");
    expect(devenvNix).not.toContain("services.");
    expect(devenvNix).not.toContain("env =");
    expect(devenvNix).not.toContain("packages =");
  });

  it("declares only requested services in devenv.nix", async () => {
    const result = await createDevenvGenerateTool().execute({ projectDir, language: "python", services: ["postgresql"] });
    expect(result.success).toBe(true);
    expect(parse(await readFile(join(projectDir, "devenv.yaml"), "utf8"))).toEqual({ version: 1 });
    const devenvNix = await readFile(join(projectDir, "devenv.nix"), "utf8");
    expect(devenvNix).toContain("languages.python.enable = true;");
    expect(devenvNix).toContain("packages = [ pkgs.python312Packages.poetry ];");
    expect(devenvNix).toContain("services.postgres.enable = true;");
    expect(devenvNix).not.toContain("services.redis");
    expect(devenvNix).toContain("DATABASE_URL");
    expect(devenvNix).not.toContain("REDIS_URL");
  });

  it("adds framework-specific packages and metadata", async () => {
    const result = await createDevenvGenerateTool().execute({
      projectDir,
      language: "python",
      framework: "fastapi",
      services: [],
    });
    expect(result.success).toBe(true);
    const devenvNix = await readFile(join(projectDir, "devenv.nix"), "utf8");
    for (const pkg of ["pkgs.python312Packages.fastapi", "pkgs.python312Packages.uvicorn", "pkgs.python312Packages.poetry"]) {
      expect(devenvNix).toContain(pkg);
    }
    expect(devenvNix).toContain('FRAMEWORK = "fastapi"');
  });

  it("writes a devenv.nix that nix-instantiate can parse", async () => {
    const nixAvailable = spawnSync("nix-instantiate", ["--version"], { timeout: 5000 }).status === 0;
    const result = await createDevenvGenerateTool().execute({
      projectDir,
      language: "rust",
      services: ["postgresql", "redis"],
    });
    expect(result.success).toBe(true);
    if (nixAvailable) {
      const parsed = spawnSync("nix-instantiate", ["--parse", join(projectDir, "devenv.nix")], {
        encoding: "utf8",
        timeout: 30000,
      });
      expect(parsed.stderr).not.toContain("syntax error");
      expect(parsed.status).toBe(0);
    }
  });

  it("supports generic projects and rejects incompatible frameworks", async () => {
    const tool = createDevenvGenerateTool();
    expect((await tool.execute({ projectDir, language: "generic", services: [] })).success).toBe(true);
    expect((await tool.execute({ projectDir, language: "haskell" })).success).toBe(false);
    expect((await tool.execute({ projectDir, language: "rust", framework: "nextjs" })).success).toBe(false);
  });
});
