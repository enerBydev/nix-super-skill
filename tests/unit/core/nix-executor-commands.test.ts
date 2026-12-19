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

  it("validates nix.eval timeoutMs before spawning", async () => {
    for (const timeoutMs of [0, 999, 1.5, 3_600_001]) {
      const result = await executor.eval({ expression: "1", timeoutMs });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain("timeoutMs");
    }
    expect(commandCalls()).toHaveLength(0);
  });

  it("applies the nix.eval timeoutMs and explains how to raise it", async () => {
    commandOutput.close = false;
    const result = await executor.eval({ expression: "1", timeoutMs: 1000 });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("timed out after 1000ms");
      expect(result.error).toContain("timeoutMs");
      expect(result.error).toContain("nix.maxBuildTime");
      expect(result.metadata).toMatchObject({ code: "TIMEOUT", timeoutMs: 1000 });
    }
  });

  it.each([
    {
      wording: "can no longer be used",
      stderr:
        "error: The option `systemd.sleep.extraConfig' can no longer be used since it's been removed. Use systemd.sleep.settings.Sleep instead.",
      option: "systemd.sleep.extraConfig",
      hint: "REMOVED_OPTION",
    },
    {
      wording: "is no longer available",
      stderr: "error: The option `services.oldThing' is no longer available",
      option: "services.oldThing",
      hint: "REMOVED_OPTION",
    },
    {
      wording: "has been removed",
      stderr: "error: The option `boot.initrd.extraFiles' has been removed. Use boot.initrd.include instead.",
      option: "boot.initrd.extraFiles",
      hint: "REMOVED_OPTION",
    },
    {
      wording: "does not exist",
      stderr: "error: The option 'services.doesNotExist' does not exist. Definition values:",
      option: "services.doesNotExist",
      hint: "UNDEFINED_OPTION",
    },
  ])("labels the $wording wording as $hint", async ({ stderr, option, hint }) => {
    commandOutput = { code: 1, stderr };
    const result = await executor.eval({ expression: "config" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain(option);
      expect(result.error).toContain("nixpkgs option error");
      expect(result.error).toContain("nix.option");
      expect(result.metadata).toMatchObject({ hint, option });
      // Both directions: a removed option is never labeled undefined and vice versa.
      expect(result.metadata?.["hint"]).not.toBe(hint === "REMOVED_OPTION" ? "UNDEFINED_OPTION" : "REMOVED_OPTION");
    }
  });

  it("ignores the nixpkgs throw source line and reports the real option", async () => {
    commandOutput = {
      code: 1,
      stderr: [
        "… while calling the 'throw' builtin",
        "  1955|           throw \"The option `${showOption optionName}' can no longer be used since it's been removed. ${replacementInstructions}\";",
        "error: The option `systemd.sleep.extraConfig' can no longer be used since it's been removed. Use systemd.sleep.settings.Sleep instead.",
      ].join("\n"),
    };
    const result = await executor.eval({ expression: "config" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.metadata).toMatchObject({ hint: "REMOVED_OPTION", option: "systemd.sleep.extraConfig" });
      expect(result.error).toContain("nixpkgs reports that the option 'systemd.sleep.extraConfig'");
      expect(result.error).not.toContain("nixpkgs reports that the option '${");
    }
  });

  it("runs nix config check without the restricted sandbox setting", async () => {
    commandOutput.stdout = "Running checks against store uri: daemon\n[PASS] All profiles are gcroots.\n";
    const result = await executor.doctor();
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const call = spawnMock.mock.calls.find(([command]) => command === "nix")!;
    const args = call[1] as string[];
    expect(args).toEqual(expect.arrayContaining(["config", "check"]));
    expect(args).not.toContain("doctor");
    const env = (call[2] as { env: Record<string, string> }).env;
    expect(env.NIX_CONFIG).not.toContain("sandbox");
  });

  it("falls back to nix doctor when config check is unavailable", async () => {
    const responses: Array<{ code: number; stdout?: string; stderr?: string }> = [
      { code: 1, stderr: "error: 'config' is not a recognised command" },
      { code: 0, stdout: "Running checks against store uri: daemon\n" },
    ];
    spawnMock.mockImplementation((command) => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        kill: ReturnType<typeof vi.fn>;
      };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = vi.fn();
      queueMicrotask(() => {
        if (String(command) === "which") {
          child.emit("exit", 0);
          return;
        }
        const response = responses.shift()!;
        if (response.stdout) child.stdout.emit("data", response.stdout);
        if (response.stderr) child.stderr.emit("data", response.stderr);
        child.emit("close", response.code);
      });
      return child as ReturnType<typeof spawn>;
    });

    const result = await executor.doctor();
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    const calls = commandCalls();
    expect(calls).toHaveLength(2);
    expect(calls[0]![1]).toEqual(expect.arrayContaining(["config", "check"]));
    expect(calls[1]![1]).toEqual(expect.arrayContaining(["doctor"]));
  });
});
