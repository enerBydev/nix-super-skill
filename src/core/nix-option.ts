// Shared NixOS option lookup for nix.option and nix.nixos.option.
//
// The standalone nixos-option executable is not part of Nix, so a stock machine
// does not have it. When it is missing, both tools fall back to a local nixpkgs
// evaluation with the installed nix CLI: nothing is installed permanently and
// the result states its backend explicitly. A fallback that cannot run (no nix,
// no nixpkgs, no network) returns an actionable error, never a fabricated
// answer.

import { execFile } from "child_process";
import { promisify } from "util";
import { ToolResult, successResult, errorResult } from "./types.js";
import { nixStringLiteral } from "./nix-literal.js";

const execFileAsync = promisify(execFile);

export const NIXOS_OPTION_BINARY = "nixos-option";

/** Backend that produced an option lookup result. */
export type OptionBackend = "nixos-option" | "nixpkgs-eval";

/** Timeout for the nixpkgs evaluation fallback (5 minutes). */
export const OPTION_FALLBACK_TIMEOUT_MS = 300000;

/** Output cap shared by both backends. */
const OPTION_MAX_BUFFER = 10 * 1024 * 1024;

/**
 * Nix expression for the local nixpkgs evaluation fallback: it evaluates an
 * empty NixOS configuration and reads one option from it. The pattern is
 * passed as a function argument, never pasted into this source.
 */
export const OPTION_EVAL_EXPRESSION = `{ pattern, nixpkgs ? null }:
let
  root = if nixpkgs == null then (builtins.getFlake "nixpkgs").outPath else nixpkgs;
  lib = import (root + "/lib");
  evaluated = import (root + "/nixos/lib/eval-config.nix") {
    system = builtins.currentSystem;
    modules = [ ];
  };
  path = lib.splitString "." pattern;
  option = lib.attrByPath path null evaluated.options;
  value = builtins.tryEval (lib.attrByPath path null evaluated.config);
  render = v:
    if lib.isFunction v then "«function»"
    else if lib.isDerivation v then "«derivation \${v.name or \"unnamed\"}»"
    else lib.generators.toPretty { } v;
in
if option == null then
  throw "NixOS option not found: \${pattern}"
else if option ? type then {
  pattern = pattern;
  type = option.type.description or null;
  description = option.description or null;
  default = if option ? default then render option.default else null;
  example = if option ? example then render option.example else null;
  value = if value.success then render value.value else null;
  declarations = map toString (option.declarations or [ ]);
  definitions = map toString (option.definitions or [ ]);
  nixpkgs = toString root;
}
else {
  pattern = pattern;
  children = builtins.attrNames option;
  nixpkgs = toString root;
}`;

export interface OptionCommand {
  binary: string;
  args: string[];
}

export interface OptionCommandOutcome {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  /** The binary itself is not available (spawn ENOENT). */
  missing: boolean;
}

export interface OptionLookupOptions {
  pattern: string;
  /** Nix binary, default "nix". */
  nixBinary?: string;
  /** nixpkgs root for the fallback; defaults to the nixpkgs flake. */
  nixpkgsPath?: string;
  /** Timeout for the installed nixos-option executable (default 60000 ms). */
  directTimeoutMs?: number;
  /** Timeout for the fallback evaluation (default OPTION_FALLBACK_TIMEOUT_MS). */
  timeoutMs?: number;
}

/** argv for the installed nixos-option executable. */
export function directOptionCommand(pattern: string): OptionCommand {
  return { binary: NIXOS_OPTION_BINARY, args: [pattern] };
}

/**
 * argv for the nixpkgs evaluation fallback. --impure is required to resolve the
 * nixpkgs flake and builtins.currentSystem; the pattern is encoded as a Nix
 * string literal, so it cannot inject expressions.
 */
export function evalOptionCommand(
  pattern: string,
  options: { nixBinary?: string; nixpkgsPath?: string } = {}
): OptionCommand {
  const nixpkgsArg = options.nixpkgsPath ? ` nixpkgs = ${nixStringLiteral(options.nixpkgsPath)};` : "";
  const expression = `(${OPTION_EVAL_EXPRESSION}) { pattern = ${nixStringLiteral(pattern)};${nixpkgsArg} }`;
  return {
    binary: options.nixBinary ?? "nix",
    args: [
      "--extra-experimental-features", "nix-command flakes",
      "eval", "--json", "--impure", "--no-write-lock-file",
      "--expr", expression,
    ],
  };
}

/** Runs one argv command without a shell, bounded by a timeout and output cap. */
export async function runOptionCommand(command: OptionCommand, timeoutMs: number): Promise<OptionCommandOutcome> {
  try {
    const { stdout, stderr } = await execFileAsync(command.binary, command.args, {
      timeout: timeoutMs,
      maxBuffer: OPTION_MAX_BUFFER,
      killSignal: "SIGKILL",
    });
    return { stdout, stderr, exitCode: 0, timedOut: false, missing: false };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string; stderr?: string; code?: number | string; killed?: boolean;
    };
    return {
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? failure.message,
      exitCode: typeof failure.code === "number" ? failure.code : null,
      timedOut: failure.killed === true,
      missing: failure.code === "ENOENT",
    };
  }
}

function tail(text: string, lines = 6): string {
  return text.trim().split("\n").slice(-lines).join("\n").trim();
}

/**
 * Looks one option up: the installed nixos-option executable first, then a
 * local nixpkgs evaluation when (and only when) that executable is missing.
 * Both success paths report the backend in metadata.
 */
export async function lookupNixosOption(options: OptionLookupOptions): Promise<ToolResult> {
  const { pattern } = options;
  const directTimeoutMs = options.directTimeoutMs ?? 60000;
  const timeoutMs = options.timeoutMs ?? OPTION_FALLBACK_TIMEOUT_MS;

  const direct = await runOptionCommand(directOptionCommand(pattern), directTimeoutMs);
  if (!direct.missing) {
    if (direct.exitCode === 0) {
      return successResult(direct.stdout.trim(), { backend: "nixos-option", pattern });
    }
    return errorResult(
      direct.timedOut ? `nixos-option timed out after ${directTimeoutMs}ms` : tail(direct.stderr) || `nixos-option exited with code ${direct.exitCode}`,
      { backend: "nixos-option", pattern, exitCode: direct.exitCode }
    );
  }

  const evaluated = await runOptionCommand(
    evalOptionCommand(pattern, { nixBinary: options.nixBinary, nixpkgsPath: options.nixpkgsPath }),
    timeoutMs
  );
  if (evaluated.missing) {
    return errorResult(
      `nixos-option is not installed and ${options.nixBinary ?? "nix"} is not available for the fallback; install Nix from https://nixos.org/download or set nix.nixBinary`,
      { backend: "nixpkgs-eval", degraded: true, pattern, reason: "NIX_NOT_FOUND" }
    );
  }
  if (evaluated.exitCode === 0) {
    let data: unknown;
    try {
      data = JSON.parse(evaluated.stdout);
    } catch {
      return errorResult("nixpkgs evaluation returned non-JSON output", {
        backend: "nixpkgs-eval",
        degraded: true,
        pattern,
        stdout: tail(evaluated.stdout),
      });
    }
    return successResult(data, {
      backend: "nixpkgs-eval",
      degraded: true,
      pattern,
      note: "nixos-option was not installed; the option was read by evaluating nixpkgs locally with nix eval",
    });
  }

  const reason = evaluated.timedOut
    ? `timed out after ${timeoutMs}ms`
    : tail(evaluated.stderr) || `exited with code ${evaluated.exitCode}`;
  return errorResult(
    [
      `nixos-option is not installed and the nixpkgs evaluation fallback failed for "${pattern}": ${reason}`,
      "Install nixos-option with: nix profile install nixpkgs#nixos-option",
      "The fallback needs nixpkgs available to nix (the nixpkgs flake, or set nix.nixpkgsPath / NIX_SUPER_SKILL_NIXPKGS_PATH).",
    ].join("\n"),
    { backend: "nixpkgs-eval", degraded: true, pattern, exitCode: evaluated.exitCode }
  );
}
