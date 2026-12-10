import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmNewsTool } from "../../../src/skills/nix-home-manager/tools/hm-news.js";
import { createHmSwitchTool } from "../../../src/skills/nix-home-manager/tools/hm-switch.js";

// These tests exercise the real child_process/execFile path by placing fake
// executables on PATH, so they must not share a module-mocking test file.
describe("home-manager tools with real fake executables", () => {
  let workDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (workDir) await rm(workDir, { recursive: true, force: true });
    workDir = undefined;
  });

  async function workspace(): Promise<string> {
    workDir = await mkdtemp(join(tmpdir(), "hm-real-"));
    return workDir;
  }

  async function installBinary(name: string, body: string): Promise<string> {
    const dir = await workspace();
    const argsFile = join(dir, `${name}-args.txt`);
    await writeFile(join(dir, name), `#!/bin/sh\nprintf '%s\\n' "$@" > "${argsFile}"\n${body}\n`);
    await chmod(join(dir, name), 0o755);
    vi.stubEnv("PATH", `${dir}:${process.env["PATH"] ?? ""}`);
    return argsFile;
  }

  it("switches a flake configuration through home-manager", async () => {
    const argsFile = await installBinary("home-manager", 'echo "activated"');
    const result = await createHmSwitchTool().execute({ flake: ".#alice", extraOptions: ["--show-trace"] });

    expect(result).toMatchObject({
      success: true,
      data: { action: "switch", stdout: "activated\n", success: true },
    });
    const args = await readFile(argsFile, "utf8");
    expect(args.trim().split("\n")).toEqual(["switch", "--flake", ".#alice", "--show-trace"]);
  });

  it("passes every allowed extra option in order", async () => {
    const argsFile = await installBinary("home-manager", 'echo "dry"');
    const result = await createHmSwitchTool().execute({
      config: "/etc/home.nix",
      extraOptions: ["--dry-run", "--verbose"],
    });

    expect(result.success).toBe(true);
    expect((await readFile(argsFile, "utf8")).trim().split("\n"))
      .toEqual(["switch", "--file", "/etc/home.nix", "--dry-run", "--verbose"]);
  });

  it("reports spawn failures as structured errors", async () => {
    vi.stubEnv("PATH", "/nonexistent-bin");
    const result = await createHmSwitchTool().execute({ flake: ".#me" });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toBeTruthy();
      expect(result.metadata).toMatchObject({ action: "switch" });
    }
  });

  it("falls back to the release URL when HOME is unset", async () => {
    vi.stubEnv("HOME", undefined);
    const result = await createHmNewsTool().execute({ channel: "unstable" });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toMatchObject({ channel: "unstable", message: "Using fallback news URL" });
    }
  });
});
