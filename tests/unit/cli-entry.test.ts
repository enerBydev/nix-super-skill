import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main } from "../../src/cli.js";
import { scheduler } from "../../src/updaters/scheduler.js";
import { shutdown } from "../../src/integrations/opencode/index.js";

let tempDir: string;
let configPath: string;

beforeEach(async () => {
  scheduler.clear();
  tempDir = await mkdtemp(join(tmpdir(), "cli-entry-"));
  configPath = join(tempDir, "config.yaml");
  vi.stubEnv("NIX_SUPER_SKILL_CONFIG", configPath);
  vi.stubEnv("NIX_SUPER_SKILL_DATA_DIR", join(tempDir, "data"));
});

afterEach(async () => {
  scheduler.clear();
  await shutdown();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

describe("cli command dispatch", () => {
  it("reports unknown commands on stderr and sets the exit code", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const previousExitCode = process.exitCode;

    try {
      await main(["frobnicate"]);
      expect(process.exitCode).toBe(1);
      expect(error).toHaveBeenCalledWith("Unknown command: frobnicate");
      expect(log.mock.calls[0]?.[0]).toContain("Usage: nix-super-skill");
    } finally {
      process.exitCode = previousExitCode;
    }
  });

  it("rejects out-of-range REST ports after initializing the skill", async () => {
    await writeFile(configPath, "");
    await expect(main(["rest", "--port", "70000"])).rejects.toThrow("Invalid port: 70000");
  });

  it("rejects non-integer REST ports", async () => {
    await writeFile(configPath, "");
    await expect(main(["rest", "--port", "1.5"])).rejects.toThrow("Invalid port: 1.5");
  });

  it("rejects invalid REST access levels", async () => {
    await writeFile(configPath, "");
    vi.stubEnv("NIX_SUPER_SKILL_REST_ACCESS", "superuser");
    await expect(main(["rest", "--port", "0"])).rejects.toThrow(
      "Invalid NIX_SUPER_SKILL_REST_ACCESS: superuser"
    );
  });

  it("runs a nixpkgs mining job through the real scheduler with a fake nix binary", async () => {
    const binDir = join(tempDir, "bin");
    await writeFile(configPath, `
updater:
  mining:
    nixpkgs:
      channel: nixos-unstable
      revision: rev1
      query: hello
      limit: 1
`);
    await writeFile(join(tempDir, "nix-payload.json"), JSON.stringify({
      "legacyPackages.x86_64-linux.hello": {
        name: "hello",
        version: "2.12",
        description: "A program that prints a greeting",
        platforms: ["x86_64-linux"],
        maintainers: [],
      },
    }));
    await mkdir(binDir, { recursive: true });
    const nixBinary = join(binDir, "nix");
    await writeFile(nixBinary, `#!/bin/sh\ncat "${join(tempDir, "nix-payload.json")}"\n`);
    await chmod(nixBinary, 0o755);
    vi.stubEnv("PATH", `${binDir}:${process.env["PATH"] ?? ""}`);

    await main(["update", "--job", "nixpkgs-mining"]);

    const status = scheduler.getJobStatus("nixpkgs-mining");
    expect(status?.runCount).toBe(1);
    expect(status?.errorCount).toBe(0);
  });

  it("starts the updater scheduler and waits for a shutdown signal", async () => {
    await writeFile(configPath, "");
    const saved: Record<string, NodeJS.SignalsListener[]> = {
      SIGINT: process.listeners("SIGINT"),
      SIGTERM: process.listeners("SIGTERM"),
    };
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      for (const listener of saved[signal]!) process.off(signal, listener);
    }

    try {
      const running = main(["update"]);
      // Wait for the shutdown handler itself instead of betting on a fixed sleep.
      await vi.waitFor(
        () => expect(process.listeners("SIGINT").length).toBeGreaterThan(0),
        { timeout: 30_000, interval: 10 }
      );
      process.emit("SIGINT");
      await expect(running).resolves.toBeUndefined();
    } finally {
      for (const signal of ["SIGINT", "SIGTERM"] as const) {
        for (const listener of saved[signal]!) process.on(signal, listener);
      }
    }
  });

  it("serves the mcp command over the stdio transport", async () => {
    await writeFile(configPath, "");
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process, "stdin")!;
    const stdoutDescriptor = Object.getOwnPropertyDescriptor(process, "stdout")!;
    Object.defineProperty(process, "stdin", { value: stdin, configurable: true });
    Object.defineProperty(process, "stdout", { value: stdout, configurable: true });

    let buffered = "";
    const response = new Promise<Record<string, unknown>>((resolve) => {
      stdout.on("data", (chunk: Buffer) => {
        buffered += chunk.toString("utf8");
        for (const line of buffered.split("\n")) {
          try {
            const message = JSON.parse(line) as { jsonrpc?: string; id?: number };
            if (message.jsonrpc === "2.0" && message.id === 1) resolve(message);
          } catch {
            // pino log lines and partial JSON are ignored
          }
        }
      });
    });

    try {
      await main(["mcp"]);
      stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"cli-test","version":"1.0.0"}}}\n');
      expect(await response).toMatchObject({
        id: 1,
        result: {
          serverInfo: { name: "nix-super-skill" },
          capabilities: { tools: {}, resources: {}, prompts: {} },
        },
      });
    } finally {
      Object.defineProperty(process, "stdin", stdinDescriptor);
      Object.defineProperty(process, "stdout", stdoutDescriptor);
    }
  });
});
