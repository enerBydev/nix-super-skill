import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "child_process";
import { NixExecutor } from "../../../src/core/nix-executor.js";
import { createNixDevelopTool } from "../../../src/skills/nix-core/tools/nix-develop.js";

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("child_process")>();
  return { ...actual, spawn: vi.fn() };
});

const spawnMock = vi.mocked(spawn);
let commandOutput: { stdout?: string; stderr?: string; close?: boolean; code?: number | null; signal?: NodeJS.Signals };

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
    if (commandOutput.stdout) child.stdout.emit("data", commandOutput.stdout);
    if (commandOutput.stderr) child.stderr.emit("data", commandOutput.stderr);
    if (commandOutput.close === false) return;
    child.emit("close", commandOutput.code === undefined ? 0 : commandOutput.code, commandOutput.signal ?? null);
  });
  return child;
}

function nixCalls(): Array<[string, string[], Record<string, unknown>]> {
  return spawnMock.mock.calls
    .filter(([command]) => command !== "which")
    .map(([command, args, options]) => [String(command), args as string[], (options ?? {}) as Record<string, unknown>]);
}

function executor(): NixExecutor {
  return new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["flakes", "nix-command"],
    sandbox: true,
    maxBuildTime: 5000,
  });
}

describe("nix.develop executor", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    commandOutput = {};
    spawnMock.mockImplementation((command) => mockChild(String(command)) as ReturnType<typeof spawn>);
  });

  it("builds argv without shell interpolation and passes hostile tokens literally", async () => {
    commandOutput.stdout = "jq-1.8.2\n";
    const hostile = "$(touch /tmp/pwned)";
    const result = await executor().develop({ flake: ".", command: ["sh", "-c", hostile] });

    expect(result.success).toBe(true);
    const [binary, args, options] = nixCalls()[0]!;
    expect(binary).toBe("nix");
    // "." resolves to a directory, so nix receives that absolute path (never
    // a relative path that would be resolved twice against the new cwd).
    expect(args).toEqual([
      "--extra-experimental-features", "nix-command flakes",
      "develop", resolve("."),
      "--command", "sh", "-c", hostile,
    ]);
    // The token reaches the child as one array element, untouched.
    expect(args.filter((arg) => arg === hostile)).toHaveLength(1);
    expect(args.at(-1)).toBe(hostile);
    // No shell is involved: the spawn call is nix with an argv array.
    expect(spawnMock.mock.calls.filter(([command]) => command === "nix")).toHaveLength(1);
    // stdin is closed, never a TTY.
    expect(options).toMatchObject({ stdio: ["ignore", "pipe", "pipe"] });
  });

  it("omits --system unless provided and runs in the flake directory when it is one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nix-develop-cwd-"));
    try {
      await executor().develop({ flake: dir, command: ["jq", "--version"] });
      let [, args, options] = nixCalls()[0]!;
      expect(args).not.toContain("--system");
      expect(options).toMatchObject({ cwd: dir });

      await executor().develop({ flake: "github:user/repo", command: ["jq", "--version"], system: "x86_64-linux" });
      [, args, options] = nixCalls()[1]!;
      expect(args.slice(args.indexOf("--system"), args.indexOf("--system") + 2)).toEqual(["--system", "x86_64-linux"]);
      expect(options).not.toHaveProperty("cwd");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes the resolved path for a relative flake instead of resolving it twice", async () => {
    const parent = mkdtempSync(join(tmpdir(), "nix-develop-relative-"));
    try {
      mkdirSync(join(parent, "proj"));
      const previousCwd = process.cwd();
      process.chdir(parent);
      try {
        await executor().develop({ flake: "./proj#devShell", command: ["jq"] });
      } finally {
        process.chdir(previousCwd);
      }
      const [, args, options] = nixCalls()[0]!;
      expect(args).toContain(`${join(parent, "proj")}#devShell`);
      expect(args).not.toContain("./proj#devShell");
      expect(options).toMatchObject({ cwd: join(parent, "proj") });
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("returns stdout, stderr, exit code and duration", async () => {
    commandOutput = { stdout: "out-text", stderr: "err-text", code: 3 };
    const result = await executor().develop({ flake: ".", command: ["false"] });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      exitCode: 3,
      stdout: "out-text",
      stderr: "err-text",
      timedOut: false,
    });
    expect((result.data as { durationMs: number }).durationMs).toBeGreaterThanOrEqual(0);
  });

  it("propagates a signal without inventing an exit code", async () => {
    commandOutput = { code: null, signal: "SIGTERM" };
    const result = await executor().develop({ flake: ".", command: ["sleep", "100"] });
    expect(result.data).toMatchObject({ exitCode: null, signal: "SIGTERM", timedOut: false });
  });

  it("kills a stalled command and returns timedOut with partial output", async () => {
    commandOutput = { close: false, stdout: "partial\n" };
    const result = await executor().develop({ flake: ".", command: ["sleep", "100"], timeoutMs: 1000 });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ exitCode: null, timedOut: true, stdout: "partial\n" });
    const child = spawnMock.mock.results.at(-1)!.value as { kill: ReturnType<typeof vi.fn> };
    expect(child.kill).toHaveBeenCalled();
  }, 10000);

  it("validates arguments before spawning anything", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ flake: "   ", command: ["jq"] }, "flake must be a non-empty"],
      [{ flake: ".", command: [] }, "command must contain at least one"],
      [{ flake: ".", command: ["jq", ""] }, "command[1] must be a non-empty string"],
      [{ flake: ".", command: ["jq"], timeoutMs: 500 }, "timeoutMs must be an integer"],
      [{ flake: ".", command: ["jq"], timeoutMs: 3_600_001 }, "timeoutMs must be an integer"],
    ];
    for (const [params, message] of cases) {
      const result = await executor().develop(params as never);
      expect(result.success, JSON.stringify(params)).toBe(false);
      expect(result.error).toContain(message);
    }
    expect(nixCalls()).toHaveLength(0);
  });

  it("rejects a flake path that does not exist", async () => {
    const result = await executor().develop({ flake: "/definitely/not/here", command: ["jq"] });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Flake path does not exist");
    expect(result.metadata).toMatchObject({ code: "FLAKE_NOT_FOUND" });
    expect(nixCalls()).toHaveLength(0);
  });

  it("reports a missing nix binary with an actionable message", async () => {
    spawnMock.mockImplementation(((command: string) => {
      if (command === "which") {
        const missing = new EventEmitter();
        queueMicrotask(() => missing.emit("error", new Error("spawn which ENOENT")));
        return missing;
      }
      return mockChild(String(command));
    }) as unknown as typeof spawn);
    const result = await executor().develop({ flake: ".", command: ["jq"] });
    expect(result.success).toBe(false);
    expect(result.error).toContain("Nix binary not found: nix");
    expect(result.error).toContain("nixos.org/download");
  });
});

describe("nix.develop tool", () => {
  it("declares the exact schema and forwards to the executor", async () => {
    const develop = vi.fn().mockResolvedValue({ success: true, data: { exitCode: 0 } });
    const tool = createNixDevelopTool({ develop } as never);
    expect(tool.name).toBe("nix.develop");
    expect(tool.parameters.required).toEqual(["flake", "command"]);
    const props = tool.parameters.properties as Record<string, Record<string, unknown>>;
    expect(props.timeoutMs).toMatchObject({ type: "integer", minimum: 1000, maximum: 3600000, default: 600000 });
    expect(props.command).toMatchObject({ type: "array", minItems: 1 });
    expect(props.flake).toMatchObject({ type: "string" });

    const params = { flake: ".", command: ["jq", "--version"] };
    await tool.execute(params);
    expect(develop).toHaveBeenCalledWith(params);
  });
});
