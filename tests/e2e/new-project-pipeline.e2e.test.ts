import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "child_process";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import { createOpenCodeSkill } from "../../src/integrations/opencode/index.js";

const nixFlakeAvailable = spawnSync("nix", ["flake", "init", "--help"], { timeout: 5000 }).status === 0;
const fixture = resolve(fileURLToPath(new URL("../fixtures/project-template/", import.meta.url)));

describe("New Project Pipeline E2E", () => {
  let tempDir: string;
  let skill: Awaited<ReturnType<typeof createOpenCodeSkill>>;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "new-project-e2e-"));
    skill = await createOpenCodeSkill();
  });

  afterEach(async () => {
    await skill.shutdown();
    await rm(tempDir, { recursive: true, force: true });
    await rm("result", { force: true });
  });

  it.skipIf(!nixFlakeAvailable)("executes new-project with a local template", async () => {
    const pipelineRunTool = skill.tools.find((tool) => tool.name === "nix.pipeline.run");
    const projectDir = join(tempDir, "generated");
    const result = await pipelineRunTool!.execute({
      pipeline: "new-project",
      params: {
        language: "rust",
        projectName: "generated",
        projectDir,
        template: `path:${fixture}`,
        useNixosModule: false,
      },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(result.data?.steps.map((step: { id: string }) => step.id)).toEqual([
      "init_flake", "generate_devenv", "validate", "first_build",
    ]);
    expect(await readFile(join(projectDir, "devenv.yaml"), "utf8")).toContain("version: 1");
  });

  it("fails with missing required parameters without executing steps", async () => {
    const pipelineRunTool = skill.tools.find((tool) => tool.name === "nix.pipeline.run");
    const result = await pipelineRunTool!.execute({ pipeline: "new-project", params: {} });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Missing required parameter");
  });

  it.skipIf(!nixFlakeAvailable)("executes migrate-shell with a local template", async () => {
    const shellPath = join(tempDir, "shell.nix");
    const targetDir = join(tempDir, "migrated");
    await writeFile(shellPath, '{ greeting = "hello"; }');
    const pipelineRunTool = skill.tools.find((tool) => tool.name === "nix.pipeline.run");
    const result = await pipelineRunTool!.execute({
      pipeline: "migrate-shell",
      params: { shellPath, targetDir, template: `path:${fixture}` },
    });

    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(await readFile(join(targetDir, "devenv.yaml"), "utf8")).toContain("version: 1");
  });
});
