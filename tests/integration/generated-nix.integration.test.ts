import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { nixStringLiteral } from "../../src/core/nix-literal.js";
import { createHmGenerateTool } from "../../src/skills/nix-home-manager/tools/hm-generate.js";
import { createNixosModuleGenTool } from "../../src/skills/nix-nixos/tools/nixos-module-gen.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

describe("generated Nix files parse and cannot be injected", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function workspace(): Promise<string> {
    dir = await mkdtemp(join(tmpdir(), "generated-nix-"));
    return dir;
  }

  const executor = new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["nix-command"],
    sandbox: true,
    maxBuildTime: 60000,
  });

  it.skipIf(!nixAvailable)("keeps Home Manager user strings inside their literals", async () => {
    const outputDir = await workspace();
    const username = 'alice"; evil = true; x = "';
    const generated = await createHmGenerateTool().execute({ outputDir, username });
    expect(generated.success, generated.success ? undefined : generated.error).toBe(true);
    if (!generated.success) return;

    const evaluated = await executor.eval({
      expression: `(import ${nixStringLiteral(generated.data.filePath)}) { config = { }; lib = { }; pkgs = { }; }`,
      strict: false,
    });
    expect(evaluated.success, evaluated.success ? undefined : evaluated.error).toBe(true);
    if (!evaluated.success) return;
    const config = evaluated.data as Record<string, any>;
    expect(config.home.username).toBe(username);
    expect(Object.hasOwn(config, "evil")).toBe(false);
  });

  it.skipIf(!nixAvailable)("keeps generated NixOS modules valid and free of injected attributes", async () => {
    const outputDir = await workspace();
    const generated = await createNixosModuleGenTool().execute({ moduleName: "my-service", outputDir });
    expect(generated.success, generated.success ? undefined : generated.error).toBe(true);
    if (!generated.success) return;

    const evaluated = await executor.eval({
      expression: `(import ${nixStringLiteral(generated.data.filePath)}) {
        config = { };
        lib = {
          mkEnableOption = _: { };
          mkOption = _: { };
          mkIf = _: value: value;
          mkAttrs = { };
          types = { package = { }; };
        };
        pkgs = { };
      }`,
      strict: false,
    });
    expect(evaluated.success, evaluated.success ? undefined : evaluated.error).toBe(true);
    if (!evaluated.success) return;
    const module = evaluated.data as Record<string, any>;
    expect(Object.hasOwn(module, "meta")).toBe(false);
    expect(Object.keys(module.options)).toEqual(["my-service"]);
    expect(Object.hasOwn(module, "evil")).toBe(false);
  });
});
