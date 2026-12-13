import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createNixosHardwareTool,
  createNixosModuleGenTool,
  createNixosOptionTool,
  createNixosRebuildTool,
  createNixosTestTool,
} from "../../../src/skills/nix-nixos/tools/index.js";

describe("nix-nixos tool execution", () => {
  let workDirs: string[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(workDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    workDirs = [];
  });

  async function workspace(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "nixos-tools-"));
    workDirs.push(dir);
    return dir;
  }

  async function installBinary(name: string, body: string): Promise<string> {
    const dir = await workspace();
    const argsFile = join(dir, `${name}-args.txt`);
    await writeFile(
      join(dir, name),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n${body}\n`,
    );
    await chmod(join(dir, name), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env["PATH"] ?? ""}`);
    return argsFile;
  }

  it("runs VM tests through nixos-rebuild build-vm", async () => {
    const argsFile = await installBinary("nixos-rebuild", 'echo "vm built"');
    const result = await createNixosTestTool().execute({ config: "/etc/nixos/configuration.nix", vm: true });

    expect(result).toMatchObject({ success: true, data: { action: "build-vm", stdout: "vm built\n", success: true } });
    expect((await readFile(argsFile, "utf8")).trim().split("\n")).toEqual([
      "build-vm", "-I", "nixos-config=/etc/nixos/configuration.nix",
    ]);
  });

  it("runs non-VM tests through nixos-rebuild test", async () => {
    const argsFile = await installBinary("nixos-rebuild", 'echo "tested"');
    const result = await createNixosTestTool().execute({ config: "/etc/nixos/configuration.nix", vm: false });

    expect(result).toMatchObject({ success: true, data: { action: "test", stdout: "tested\n", success: true } });
    expect((await readFile(argsFile, "utf8")).trim().split("\n")).toEqual([
      "test", "-I", "nixos-config=/etc/nixos/configuration.nix",
    ]);
  });

  it("returns NixOS test failures with their inputs", async () => {
    await installBinary("nixos-rebuild", 'echo "vm exploded" >&2\nexit 7');
    const result = await createNixosTestTool().execute({ config: "/tmp/config.nix", vm: true });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("vm exploded");
      expect(result.metadata).toEqual({ config: "/tmp/config.nix", vm: true });
    }
  });

  it("writes generated hardware configuration to the requested path", async () => {
    const dir = await workspace();
    const outputPath = join(dir, "hardware-configuration.nix");
    await installBinary("nixos-generate-config", 'echo "{ boot.loader.grub.enable = true; }"');

    const result = await createNixosHardwareTool().execute({ outputPath });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ outputPath, message: "Hardware configuration generated" });
      expect(result.data.content).toContain("boot.loader.grub.enable");
    }
    expect(await readFile(outputPath, "utf8")).toContain("boot.loader.grub.enable");
  });

  it("returns hardware generation failures", async () => {
    const outputPath = join(await workspace(), "hardware.nix");
    await installBinary("nixos-generate-config", 'echo "no hardware" >&2\nexit 1');
    const result = await createNixosHardwareTool().execute({ outputPath });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("no hardware");
      expect(result.metadata).toEqual({ outputPath });
    }
  });

  it("trims nixos-option output and reports lookup failures", async () => {
    await installBinary("nixos-option", 'echo "  { enable = true; }  "');
    expect(await createNixosOptionTool().execute({ pattern: "services.nginx.enable" })).toMatchObject({
      success: true,
      data: "{ enable = true; }",
    });

    await installBinary("nixos-option", 'echo "unknown option" >&2\nexit 1');
    const failed = await createNixosOptionTool().execute({ pattern: "missing.option" });
    expect(failed.success).toBe(false);
    if (!failed.success) {
      expect(failed.error).toContain("unknown option");
      expect(failed.metadata).toMatchObject({ backend: "nixos-option", pattern: "missing.option", exitCode: 1 });
    }
  });

  it("validates rebuild maxTime boundaries before invoking the CLI", async () => {
    const argsFile = await installBinary("nixos-rebuild", 'echo "rebuilt"');
    const tool = createNixosRebuildTool();

    for (const maxTime of [999, 3600001, 1.5]) {
      expect((await tool.execute({ action: "switch", maxTime, flake: ".#host" })).success).toBe(false);
    }

    expect((await tool.execute({ action: "switch", maxTime: 1000, flake: ".#host" })).success).toBe(true);
    expect((await readFile(argsFile, "utf8")).trim().split("\n")).toEqual(["switch", "--flake", ".#host"]);
    expect((await tool.execute({ action: "boot", maxTime: 3600000, config: "/etc/nixos/configuration.nix" })).success).toBe(true);
  });

  it("requires an explicit target for activating rebuild actions", async () => {
    await installBinary("nixos-rebuild", 'echo "rebuilt"');
    const tool = createNixosRebuildTool();

    for (const action of ["switch", "boot", "test"]) {
      const result = await tool.execute({ action });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("requires an explicit target");
        expect(result.error).toContain("refusing implicit activation");
      }
    }

    expect((await tool.execute({ action: "switch", flake: ".#host", config: "/etc/nixos/configuration.nix" })).success)
      .toBe(false);

    // Non-activating actions do not require a target.
    expect((await tool.execute({ action: "build-vm" })).success).toBe(true);
    expect((await tool.execute({ action: "dry-activate" })).success).toBe(true);
  });

  it("returns rebuild failures with the exit code", async () => {
    await installBinary("nixos-rebuild", 'echo "switch failed" >&2\nexit 5');
    const result = await createNixosRebuildTool().execute({ action: "switch", flake: ".#host" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("switch failed");
      expect(result.metadata).toMatchObject({ action: "switch", exitCode: 5 });
    }
  });

  it("generates module skeletons with and without an enable option", async () => {
    const dir = await workspace();
    const tool = createNixosModuleGenTool();

    const withOption = await tool.execute({ moduleName: "my-service", outputDir: dir });
    expect(withOption.success).toBe(true);
    if (withOption.success) {
      expect(withOption.data.content).toContain("lib.mkEnableOption");
      expect(withOption.data.content).toContain('options."my-service"');
      expect(withOption.data.content).toContain('config = lib.mkIf config."my-service".enable');
    }

    const withoutOption = await tool.execute({ moduleName: "plain", outputDir: dir, enableOption: false });
    expect(withoutOption.success).toBe(true);
    if (withoutOption.success) {
      expect(withoutOption.data.content).not.toContain("mkEnableOption");
      expect(withoutOption.data.content).not.toContain("mkIf");
    }
    expect(await readFile(join(dir, "plain.nix"), "utf8")).toContain("plain");
  });

  it("emits Nix that nix-instantiate can parse", async () => {
    const nixAvailable = spawnSync("nix-instantiate", ["--version"], { timeout: 5000 }).status === 0;
    const dir = await workspace();
    const tool = createNixosModuleGenTool();
    const result = await tool.execute({ moduleName: "my-service", outputDir: dir });
    expect(result.success).toBe(true);

    if (nixAvailable) {
      const parsed = spawnSync("nix-instantiate", ["--parse", join(dir, "my-service.nix")], {
        encoding: "utf8",
        timeout: 30000,
      });
      expect(parsed.stderr).not.toContain("syntax error");
      expect(parsed.status).toBe(0);
    }
  });

  it("returns module generation errors when the output directory is a file", async () => {
    const dir = await workspace();
    const blocker = join(dir, "blocker");
    await writeFile(blocker, "file");

    const result = await createNixosModuleGenTool().execute({ moduleName: "broken", outputDir: blocker });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeTruthy();
      expect(result.metadata).toEqual({ moduleName: "broken", outputDir: blocker });
    }
  });

  it("confines generated module files to outputDir", async () => {
    const dir = await workspace();
    const tool = createNixosModuleGenTool();
    const rejected = [
      "../escape",
      "..",
      "/etc/passwd",
      "a/../../b",
      "a\\b",
      'x"; evil = true; y = "',
      "${builtins.readFile /etc/hostname}",
      "",
    ];
    for (const moduleName of rejected) {
      const result = await tool.execute({ moduleName, outputDir: dir });
      expect(result.success, moduleName).toBe(false);
      if (!result.success) {
        expect(result.error).toContain("moduleName");
        expect(result.metadata).toEqual({ moduleName, outputDir: dir });
      }
    }
    // Nothing escaped into the parent directory.
    expect(await readdir(dir)).toEqual([]);
  });

  it("refuses to write a module through a symlink", async () => {
    const dir = await workspace();
    const outsideDir = await workspace();
    const outsideFile = join(outsideDir, "target.nix");
    await writeFile(outsideFile, "original");
    await symlink(outsideFile, join(dir, "demo.nix"));

    const result = await createNixosModuleGenTool().execute({ moduleName: "demo", outputDir: dir });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("symlink");
      expect(result.metadata).toEqual({ moduleName: "demo", outputDir: dir });
    }
    expect(await readFile(outsideFile, "utf8")).toBe("original");
  });

  it("writes dotted module names as files inside outputDir", async () => {
    const dir = await workspace();
    const result = await createNixosModuleGenTool().execute({ moduleName: "services.demo", outputDir: dir });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.filePath).toBe(join(dir, "services.demo.nix"));
      expect(result.data.content).toContain("options.services.demo");
      expect(result.data.content).toContain('enable = lib.mkEnableOption "services.demo"');
      expect(result.data.content).not.toContain("meta =");
    }
  });
});
