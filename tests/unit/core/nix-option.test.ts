import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OPTION_FALLBACK_TIMEOUT_MS,
  directOptionCommand,
  evalOptionCommand,
  lookupNixosOption,
  runOptionCommand,
} from "../../../src/core/nix-option.js";

// Unit coverage for fallback selection and command construction without any
// nix: real child processes run against shell-script stand-ins on PATH.

describe("nix-option fallback", () => {
  let workDirs: string[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(workDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    workDirs = [];
  });

  async function workspace(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "nix-option-"));
    workDirs.push(dir);
    return dir;
  }

  /** Installs shell stand-ins and points PATH at only that directory. */
  async function installBinaries(binaries: Record<string, string>): Promise<string> {
    const dir = await workspace();
    for (const [name, body] of Object.entries(binaries)) {
      await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
      await chmod(join(dir, name), 0o755);
    }
    vi.stubEnv("PATH", dir);
    return dir;
  }

  it("builds the direct nixos-option argv", () => {
    expect(directOptionCommand("services.postgresql.enable")).toEqual({
      binary: "nixos-option",
      args: ["services.postgresql.enable"],
    });
  });

  it("builds a nix eval argv that passes the pattern as a Nix string, not source", () => {
    const command = evalOptionCommand('services.x".enable or builtins.readFile "/etc/hostname', { nixpkgsPath: "/nix/store/abc-source" });
    expect(command.binary).toBe("nix");
    expect(command.args.slice(0, 3)).toEqual(["--extra-experimental-features", "nix-command flakes", "eval"]);
    expect(command.args).toEqual(expect.arrayContaining(["--json", "--impure", "--no-write-lock-file", "--expr"]));
    const expression = command.args[command.args.indexOf("--expr") + 1]!;
    // The hostile pattern survives only as an escaped string literal.
    expect(expression).toContain('pattern = "services.x\\".enable or builtins.readFile \\"/etc/hostname";');
    expect(expression).toContain('nixpkgs = "/nix/store/abc-source";');
    expect(expression).not.toContain('pattern = services.x".enable');
  });

  it("omits the nixpkgs argument when no path is configured", () => {
    const expression = evalOptionCommand("a.b").args.at(-1)!;
    expect(expression).not.toMatch(/nixpkgs = "/);
    expect(expression).toMatch(/\{ pattern = "a\.b"; \}$/);
  });

  it("uses the installed nixos-option and never evaluates nixpkgs", async () => {
    const dir = await installBinaries({
      "nixos-option": 'printf "  option details  "',
      nix: 'echo "nix must not run" >&2; exit 9',
    });
    const result = await lookupNixosOption({ pattern: "services.nginx.enable" });
    expect(result).toMatchObject({ success: true, data: "option details" });
    expect(result.metadata).toEqual({ backend: "nixos-option", pattern: "services.nginx.enable" });
    expect(dir).toBeTruthy();
  });

  it("falls back to nix eval when nixos-option is missing and reports the backend", async () => {
    await installBinaries({
      nix: 'printf \'{"value":"false","type":"boolean"}\'',
    });
    const result = await lookupNixosOption({ pattern: "services.postgresql.enable" });
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ value: "false", type: "boolean" });
    expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true, pattern: "services.postgresql.enable" });
  });

  it("returns an actionable error, not a fake success, when nix is also missing", async () => {
    await installBinaries({});
    const result = await lookupNixosOption({ pattern: "services.nginx.enable" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("nixos-option is not installed");
      expect(result.error).toContain("Nix");
      expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true, reason: "NIX_NOT_FOUND" });
    }
  });

  it("returns an actionable error when the fallback evaluation fails", async () => {
    await installBinaries({
      nix: 'echo "error: NixOS option not found: bogus" >&2; exit 1',
    });
    const result = await lookupNixosOption({ pattern: "bogus.option" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("NixOS option not found: bogus");
      expect(result.error).toContain("nix profile install nixpkgs#nixos-option");
      expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true, exitCode: 1 });
    }
  });

  it("reports a non-zero nixos-option exit without falling back", async () => {
    await installBinaries({
      "nixos-option": 'echo "unknown option" >&2; exit 2',
      nix: 'echo "nix must not run" >&2; exit 9',
    });
    const result = await lookupNixosOption({ pattern: "missing.option" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("unknown option");
      expect(result.metadata).toMatchObject({ backend: "nixos-option", exitCode: 2 });
    }
  });

  it("bounds the fallback with a timeout", async () => {
    await installBinaries({ nix: "while :; do :; done" });
    const started = Date.now();
    const result = await lookupNixosOption({ pattern: "services.nginx.enable", timeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(10000);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("timed out");
    }
  }, 15000);

  it("keeps the fallback timeout as the documented default", () => {
    expect(OPTION_FALLBACK_TIMEOUT_MS).toBe(300000);
  });

  it("captures a missing binary as a spawn error", async () => {
    await installBinaries({});
    const outcome = await runOptionCommand({ binary: "definitely-not-a-real-binary", args: [] }, 5000);
    expect(outcome).toMatchObject({ missing: true, exitCode: null });
  });
});
