import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NixExecutor } from "../../../src/core/nix-executor.js";

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return { ...actual, spawn: vi.fn() };
});

const spawnMock = vi.mocked(spawn);
let commandOutput: { stdout?: string; stderr?: string; close?: boolean; code?: number };

function mockChild(command: string): EventEmitter {
  const child = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();

  queueMicrotask(() => {
    if (command === "which") {
      child.emit("exit", 0);
      return;
    }
    if (commandOutput.close === false) return;
    if (commandOutput.stdout) child.stdout.emit("data", commandOutput.stdout);
    if (commandOutput.stderr) child.stderr.emit("data", commandOutput.stderr);
    child.emit("close", commandOutput.code ?? 0);
  });
  return child;
}

function commandCalls(): Array<[string, string[]]> {
  return spawnMock.mock.calls
    .filter(([command]) => command !== "which")
    .map(([command, args]) => [String(command), args as string[]]);
}

describe("NixExecutor command contracts", () => {
  let executor: NixExecutor;

  beforeEach(() => {
    spawnMock.mockReset();
    commandOutput = {};
    spawnMock.mockImplementation((command) => mockChild(String(command)) as ReturnType<typeof spawn>);
    executor = new NixExecutor({
      nixBinary: "nix",
      experimentalFeatures: ["flakes", "nix-command"],
      sandbox: true,
      maxBuildTime: 100,
    });
  });

  it("uses exactly one eval input mode", async () => {
    const invalid = await executor.eval({ expression: "1", file: "/tmp/test.nix" });
    expect(invalid.success).toBe(false);
    expect(commandCalls()).toHaveLength(0);

    commandOutput.stdout = "42";
    const result = await executor.eval({ file: "/tmp/test.nix" });
    expect(result.success).toBe(true);
    const [, args] = commandCalls()[0]!;
    expect(args).toContain("--file");
    expect(args).not.toContain("--expr");
    expect(args).not.toContain("--impure");
  });

  it("selects build outputs using installable syntax", async () => {
    commandOutput.stdout = "[]";
    await executor.build({ path: "nixpkgs#hello", outputs: ["out", "dev"] });
    const [, args] = commandCalls()[0]!;
    expect(args).toContain("nixpkgs#hello^out");
    expect(args).toContain("nixpkgs#hello^dev");
    expect(args).not.toContain("--outputs");
  });

  it("uses path installables for absolute build paths", async () => {
    commandOutput.stdout = "[]";
    await executor.build({ path: "/tmp/project" });
    const [, args] = commandCalls()[0]!;
    expect(args).toContain("path:/tmp/project");
  });

  it("searches nixpkgs and applies the limit client-side", async () => {
    commandOutput.stdout = JSON.stringify({ first: {}, second: {} });
    const result = await executor.search({ query: "hello", limit: 1 });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ first: {} });
    const [, args] = commandCalls()[0]!;
    expect(args.slice(-2)).toEqual(["nixpkgs", "hello"]);
    expect(args).not.toContain("--limit");
  });

  it("rejects selective display flags before running any command", async () => {
    for (const flag of ["showType", "showDescription", "showDefault", "showExample"] as const) {
      const result = await executor.option({ pattern: "services.nginx.enable", [flag]: true });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain("selective display flags are not supported");
    }
    expect(commandCalls()).toHaveLength(0);
  });

  it("rejects unsupported flake overwrite instead of passing --force", async () => {
    const result = await executor.flakeInit({ template: "template", targetDir: "/tmp/project", overwrite: true });
    expect(result.success).toBe(false);
    expect(commandCalls()).toHaveLength(0);
  });

  it("returns flake check text without --json", async () => {
    commandOutput.stderr = "check passed\n";
    const result = await executor.flakeCheck("/tmp/flake", false);
    expect(result).toMatchObject({ success: true, data: "check passed" });
    const [, args] = commandCalls()[0]!;
    expect(args).not.toContain("--json");
    expect(args.at(-1)).toBe("/tmp/flake");
  });

  it("never writes lock files for read-only commands", async () => {
    commandOutput.stdout = "1";
    await executor.eval({ expression: "1" });
    commandOutput.stdout = "{}";
    await executor.flakeShow("/tmp/flake");
    commandOutput.stdout = "";
    await executor.flakeCheck("/tmp/flake", false);

    expect(commandCalls().length).toBe(3);
    for (const [command, args] of commandCalls()) {
      expect(command).toBe("nix");
      expect(args).toContain("--no-write-lock-file");
    }
  });

  it("passes flake update inputs positionally", async () => {
    commandOutput.stderr = "updated\n";
    const result = await executor.flakeUpdate("/tmp/flake", ["nixpkgs", "devenv"]);
    expect(result.success).toBe(true);
    const [, args] = commandCalls()[0]!;
    expect(args).toEqual(expect.arrayContaining(["update", "nixpkgs", "devenv", "--flake", "/tmp/flake"]));
    expect(args).not.toContain("--input");
    expect(args).not.toContain("--json");
  });

  it("returns garbage collection output without --json", async () => {
    commandOutput.stdout = "0 store paths deleted\n";
    const result = await executor.gc();
    expect(result).toMatchObject({ success: true, data: "0 store paths deleted" });
    expect(commandCalls()[0]![1]).not.toContain("--json");
  });

  it("sanitizes the child process environment", async () => {
    process.env.NIX_SUPER_SKILL_TEST_SECRET = "must-not-propagate";
    commandOutput.stdout = "1";
    try {
      await executor.eval({ expression: "1" });
      const [, , options] = spawnMock.mock.calls.find(([command]) => command === "nix")!;
      const env = (options as { env: Record<string, string> }).env;
      expect(env.NIX_SUPER_SKILL_TEST_SECRET).toBeUndefined();
      expect(env.PATH).toBeDefined();
      expect(env.NIX_CONFIG).toContain("experimental-features");
    } finally {
      delete process.env.NIX_SUPER_SKILL_TEST_SECRET;
    }
  });

  it("returns non-Nix errors without recursing", async () => {
    commandOutput.stdout = "not-json";
    const result = await executor.eval({ expression: "1" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("JSON");
  });

  it("redacts credentials from error output", async () => {
    commandOutput = { code: 1, stderr: "token=secret-value Bearer abc123" };
    const result = await executor.eval({ expression: "secret = true;" });
    expect(result.success).toBe(false);
    expect(result.metadata?.["stderr"]).toContain("<redacted>");
    expect(result.metadata?.["stderr"]).not.toContain("secret-value");
    expect(result.metadata?.["stderr"]).not.toContain("abc123");
  });

  it("passes an absolute DIR to direnv exec while keeping a relative spawn cwd", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "direnv-relative-")));
    const previous = process.cwd();
    try {
      await mkdir(join(root, "project"));
      await writeFile(join(root, "project", ".envrc"), "use flake\n");
      process.chdir(root);

      const withDirenv = new NixExecutor({
        nixBinary: "nix",
        experimentalFeatures: [],
        sandbox: true,
        maxBuildTime: 100,
        direnvExec: true,
      });
      const result = await withDirenv.flakeInit({ template: "template", targetDir: "project" });
      expect(result.success, result.success ? undefined : result.error).toBe(true);

      const direnvCall = spawnMock.mock.calls.find(([command]) => command === "direnv");
      expect(direnvCall).toBeDefined();
      const [, args, options] = direnvCall!;
      expect(args!.slice(0, 3)).toEqual(["exec", join(root, "project"), "nix"]);
      // The child still runs in the original (relative) cwd.
      expect((options as { cwd?: string }).cwd).toBe("project");
    } finally {
      process.chdir(previous);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("times out and terminates a stalled process", async () => {
    commandOutput.close = false;
    const result = await executor.eval({ expression: "1" });
    expect(result.success).toBe(false);
    expect(result.error).toContain("timed out");
  });
});
