import { describe, it, expect, vi, afterEach } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFlakeInitTool,
  createFlakeShowTool,
  createFlakeCheckTool,
  createFlakeUpdateTool,
  createFlakeTemplateTool,
  createFlakeLockTool,
} from "../../../src/skills/nix-flakes/tools/index.js";
import { successResult } from "../../../src/core/types.js";

// Create index file for flakes tools

describe("nix-flakes tools", () => {
  const mockExecutor = {
    flakeInit: async () => ({ success: true, data: "initialized" }),
    flakeShow: async () => ({ success: true, data: {} }),
    flakeCheck: async () => ({ success: true, data: {} }),
    flakeUpdate: async () => ({ success: true, data: {} }),
  };

  it("should create flake.init tool", () => {
    const tool = createFlakeInitTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.init");
    expect(tool.parameters.required).toContain("template");
    expect(tool.parameters.required).toContain("targetDir");
  });

  it("should create flake.show tool", () => {
    const tool = createFlakeShowTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.show");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.check tool", () => {
    const tool = createFlakeCheckTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.check");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.update tool", () => {
    const tool = createFlakeUpdateTool(mockExecutor as any);
    expect(tool.name).toBe("nix.flake.update");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should create flake.template tool", () => {
    const tool = createFlakeTemplateTool();
    expect(tool.name).toBe("nix.flake.template");
    expect(tool.parameters.required).toEqual([]);
  });

  it("should create flake.lock tool", () => {
    const tool = createFlakeLockTool();
    expect(tool.name).toBe("nix.flake.lock");
    expect(tool.parameters.required).toContain("flake");
  });

  it("should list templates", async () => {
    const tool = createFlakeTemplateTool();
    const result = await tool.execute({ action: "list" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.templates).toBeDefined();
      expect(result.data.templates.length).toBeGreaterThan(0);
    }
  });
});

describe("nix-flakes tool execution", () => {
  const executor = {
    flakeInit: vi.fn().mockResolvedValue(successResult("initialized")),
    flakeShow: vi.fn().mockResolvedValue(successResult({ packages: {} })),
    flakeCheck: vi.fn().mockResolvedValue(successResult("checked")),
    flakeUpdate: vi.fn().mockResolvedValue(successResult("updated")),
  };

  it("forwards flake.init options and reports the resolved target", async () => {
    const params = { template: "github:org/tpl#rust", targetDir: "/tmp/project", overwrite: false };
    const result = await createFlakeInitTool(executor as any).execute(params);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({
      stdout: "initialized",
      targetDir: "/tmp/project",
      flakePath: "/tmp/project/flake.nix",
    });
    expect(executor.flakeInit).toHaveBeenCalledWith(params);
  });

  it("forwards flake.show and flake.check references", async () => {
    expect(await createFlakeShowTool(executor as any).execute({ flake: "/tmp/flake", json: true }))
      .toEqual(successResult({ packages: {} }));
    expect(executor.flakeShow).toHaveBeenCalledWith("/tmp/flake");

    expect(await createFlakeCheckTool(executor as any).execute({ flake: "/tmp/flake", allSystems: false }))
      .toEqual(successResult("checked"));
    expect(executor.flakeCheck).toHaveBeenCalledWith("/tmp/flake", false);
  });

  it("forwards selective flake.update inputs", async () => {
    expect(await createFlakeUpdateTool(executor as any).execute({ flake: "/tmp/flake", inputs: ["nixpkgs"] }))
      .toEqual(successResult("updated"));
    expect(executor.flakeUpdate).toHaveBeenCalledWith("/tmp/flake", ["nixpkgs"]);
  });

  it("describes known templates and rejects unknown ones", async () => {
    const tool = createFlakeTemplateTool();

    const known = await tool.execute({ action: "show", template: "rust-app" });
    expect(known.success).toBe(true);
    if (known.success) {
      expect(known.data.description).toContain("Rust");
      expect(known.data.files).toContain("flake.nix");
    }

    const unknown = await tool.execute({ action: "show", template: "does-not-exist" });
    expect(unknown.success).toBe(false);
    if (!unknown.success) {
      expect(unknown.error).toContain("Unknown template");
      expect(unknown.metadata?.templates).toEqual(expect.arrayContaining(["rust-app"]));
    }
  });

  it("validates template show/create arguments and rejects unknown actions", async () => {
    const tool = createFlakeTemplateTool();
    expect(await tool.execute({ action: "show" })).toMatchObject({ success: false, error: expect.stringContaining("Template name") });
    expect(await tool.execute({ action: "create", template: "rust-app" })).toMatchObject({
      success: false,
      error: expect.stringContaining("targetDir"),
    });
    expect(await tool.execute({ action: "explode" })).toMatchObject({
      success: false,
      error: expect.stringContaining("Unknown action"),
    });
  });

  describe("packaged template scaffolding", () => {
    let workDir: string | undefined;

    afterEach(async () => {
      if (workDir) await rm(workDir, { recursive: true, force: true });
      workDir = undefined;
    });

    async function tempTarget(name = "project"): Promise<string> {
      workDir = await mkdtemp(join(tmpdir(), "flake-template-"));
      return join(workDir, name);
    }

    it("copies a packaged template into the target directory", async () => {
      const target = await tempTarget();
      const result = await createFlakeTemplateTool().execute({ action: "create", template: "rust-app", targetDir: target });

      expect(result.success).toBe(true);
      expect(await readFile(join(target, "flake.nix"), "utf8")).toContain("description");
      expect(await readFile(join(target, "devenv.nix"), "utf8")).toContain("programs.cargo.enable");
    });

    it("refuses to scaffold into a non-empty target", async () => {
      const target = await tempTarget();
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "existing.txt"), "keep me");
      const result = await createFlakeTemplateTool().execute({ action: "create", template: "rust-app", targetDir: target });
      expect(result.success).toBe(false);
      expect(await readFile(join(target, "existing.txt"), "utf8")).toBe("keep me");
    });

    it("scaffolds into an existing empty directory", async () => {
      const target = await tempTarget();
      await mkdir(target, { recursive: true });
      const result = await createFlakeTemplateTool().execute({ action: "create", template: "devenv-project", targetDir: target });
      expect(result.success).toBe(true);
      expect(await readFile(join(target, "flake.nix"), "utf8")).toContain("Generic devenv project");
    });

    it("flake.init copies a packaged template without invoking nix", async () => {
      const target = await tempTarget("init");
      const executor = { flakeInit: vi.fn() };
      const result = await createFlakeInitTool(executor as any).execute({ template: "python-pkg", targetDir: target });

      expect(result.success).toBe(true);
      expect(executor.flakeInit).not.toHaveBeenCalled();
      expect(await readFile(join(target, "flake.nix"), "utf8")).toContain("Python");
    });

    it("flake.init reports the resolved target for an external template", async () => {
      const target = await tempTarget("external");
      const executor = { flakeInit: vi.fn(async () => successResult("initialized from path template")) };
      const result = await createFlakeInitTool(executor as any).execute({
        template: "path:/tmp/opencode/fixture-template",
        targetDir: target,
      });

      expect(result.success).toBe(true);
      expect(executor.flakeInit).toHaveBeenCalledOnce();
      // The executor only returns stdout, but pipeline outputs reference
      // targetDir/flakePath, so they must be present for external templates too.
      expect(result.data).toMatchObject({
        stdout: "initialized from path template",
        targetDir: target,
        flakePath: join(target, "flake.nix"),
      });
    });
  });
});

describe("python-pkg template output shape", () => {
  let workDir: string | undefined;

  afterEach(async () => {
    if (workDir) await rm(workDir, { recursive: true, force: true });
    workDir = undefined;
  });

  async function scaffoldPython(): Promise<{ dir: string; flake: string; devenv: string }> {
    workDir = await mkdtemp(join(tmpdir(), "python-pkg-shape-"));
    const dir = join(workDir, "python-project");
    const result = await createFlakeInitTool({ flakeInit: vi.fn() } as any)
      .execute({ template: "python-pkg", targetDir: dir });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    return {
      dir,
      flake: await readFile(join(dir, "flake.nix"), "utf8"),
      devenv: await readFile(join(dir, "devenv.nix"), "utf8"),
    };
  }

  it("does not nest the system attribute twice inside eachDefaultSystem", async () => {
    const { flake } = await scaffoldPython();
    expect(flake).toContain("flake-utils.lib.eachDefaultSystem");
    expect(flake).not.toMatch(/packages\.\$\{system\}\.default/);
    expect(flake).not.toMatch(/apps\.\$\{system\}\.default/);
    expect(flake).not.toMatch(/devShells\.\$\{system\}\.default/);
    expect(flake).toMatch(/^\s+packages\.default = /m);
    expect(flake).toMatch(/^\s+apps\.default = /m);
    expect(flake).toMatch(/^\s+devShells\.default = /m);
    expect(flake).toMatch(/^\s+checks\.test = /m);
  });

  it("has no unsupported app args, no unbound pytest, and no removed poetry package", async () => {
    const { flake, devenv } = await scaffoldPython();
    expect(flake).not.toMatch(/\bargs\s*=/);
    expect(flake).not.toContain("pytest\n");
    expect(flake).toContain("nativeBuildInputs = [ pythonEnv ]");
    expect(flake).not.toContain("poetry2nix");
    expect(flake).not.toContain("python312Packages.poetry");
    expect(devenv).not.toContain("python312Packages.poetry");
    // devenv defaults languages.python.package to pkgs.python3; the template
    // installs pytest from python312Packages, so the interpreter must match.
    expect(devenv).toContain("languages.python.package = pkgs.python312;");
  });

  it("keeps the devShell a plain mkShell that does not force devenv test derivations", async () => {
    const { flake } = await scaffoldPython();
    expect(flake).toContain("devShells.default = pkgs.mkShell {");
    expect(flake).not.toContain("devenv.lib.mkShell");
    expect(flake).not.toContain("devenv.url");
    expect(flake).not.toContain("nixos-24.11");
  });
});

describe("nix.flake.lock", () => {
  let binDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (binDir) await rm(binDir, { recursive: true, force: true });
  });

  async function installFakeNix(): Promise<string> {
    binDir = await mkdtemp(join(tmpdir(), "fake-nix-"));
    const argsFile = join(binDir, "args.txt");
    const script = `#!/bin/sh
printf '%s\\n' "$@" > "${argsFile}"
case "$FAKE_NIX_MODE" in
  fail) echo "lock failed" >&2; exit 1 ;;
  invalid) echo "not json"; exit 0 ;;
  *) echo '{"locked":true}' ;;
esac
`;
    await writeFile(join(binDir, "nix"), script);
    await chmod(join(binDir, "nix"), 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env["PATH"] ?? ""}`);
    return argsFile;
  }

  it("locks a flake and forwards inputs to the nix CLI", async () => {
    const argsFile = await installFakeNix();
    const result = await createFlakeLockTool().execute({ flake: "/tmp/flake", inputs: ["nixpkgs", "home-manager"] });

    expect(result).toEqual(successResult({ locked: true }));
    expect((await readFile(argsFile, "utf8")).trim().split("\n")).toEqual([
      "flake", "lock", "--json",
      "--input", "nixpkgs",
      "--input", "home-manager",
      "/tmp/flake",
    ]);
  });

  it("reports CLI failures with the flake reference", async () => {
    await installFakeNix();
    vi.stubEnv("FAKE_NIX_MODE", "fail");
    const result = await createFlakeLockTool().execute({ flake: "/tmp/flake" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("lock failed");
      expect(result.metadata).toEqual({ flake: "/tmp/flake" });
    }
  });

  it("reports invalid JSON output", async () => {
    await installFakeNix();
    vi.stubEnv("FAKE_NIX_MODE", "invalid");
    const result = await createFlakeLockTool().execute({ flake: "/tmp/flake" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toMatch(/JSON|Unexpected/i);
      expect(result.metadata).toEqual({ flake: "/tmp/flake" });
    }
  });
});