import { describe, it, expect, vi, afterEach } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

  it("forwards flake.init options", async () => {
    const params = { template: "github:org/tpl#rust", targetDir: "/tmp/project", overwrite: false };
    expect(await createFlakeInitTool(executor as any).execute(params)).toEqual(successResult("initialized"));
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

  it("describes known and unknown templates", async () => {
    const tool = createFlakeTemplateTool();

    const known = await tool.execute({ action: "show", template: "rust-app" });
    expect(known.success).toBe(true);
    if (known.success) {
      expect(known.data.description).toContain("Rust");
      expect(known.data.files).toContain("flake.nix");
    }

    const unknown = await tool.execute({ action: "show", template: "does-not-exist" });
    expect(unknown.success).toBe(true);
    if (unknown.success) {
      expect(unknown.data.description).toBe("No description available");
      expect(unknown.data.files).toEqual([]);
    }
  });

  it("validates template show/create arguments and rejects unknown actions", async () => {
    const tool = createFlakeTemplateTool();
    expect(await tool.execute({ action: "show" })).toMatchObject({ success: false, error: expect.stringContaining("Template name") });
    expect(await tool.execute({ action: "create", template: "rust-app" })).toMatchObject({
      success: false,
      error: expect.stringContaining("targetDir"),
    });
    expect(await tool.execute({ action: "create", template: "rust-app", targetDir: "/tmp/out" })).toMatchObject({
      success: true,
    });
    expect(await tool.execute({ action: "explode" })).toMatchObject({
      success: false,
      error: expect.stringContaining("Unknown action"),
    });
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