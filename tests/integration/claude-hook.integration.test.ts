// Drives the real built CLI the way Claude Code invokes a UserPromptSubmit
// hook: JSON on stdin, context JSON on stdout. Each test spawns the CLI once,
// because a cold start is the slow part on a loaded machine.
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..", "..");
const cli = join(root, "dist", "cli.js");

function runHook(input: string, args: string[] = []): string {
  return execFileSync(process.execPath, [cli, "claude-hook", ...args], { input, encoding: "utf8" });
}

const payload = JSON.stringify({
  session_id: "abc123",
  transcript_path: "/home/user/.claude/projects/example/abc123.jsonl",
  cwd: "/home/user/project",
  permission_mode: "default",
  hook_event_name: "UserPromptSubmit",
  prompt: "build my flake.nix",
});

describe("claude-hook CLI", () => {
  it("reads a realistic UserPromptSubmit payload and emits additionalContext", () => {
    const parsed = JSON.parse(runHook(payload));
    expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("Nix work detected");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("mcp__nix-super-skill__<tool>");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("mcp__nix-super-skill__nix_eval");
  });

  it("exits cleanly with no output for invalid stdin", () => {
    expect(runHook("not json")).toBe("");
  });

  it("exits cleanly with no output for empty stdin", () => {
    // execFileSync does not close stdin for an empty string input, so use
    // whitespace here; the literal empty string is covered by unit tests.
    expect(runHook(" ")).toBe("");
  });

  it("exits cleanly with no output for a non-object payload", () => {
    expect(runHook("[]")).toBe("");
  });

  it("is silent for non-Nix prompts", () => {
    expect(runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "write a poem" }))).toBe("");
  });

  it("forces the protocol with --always", () => {
    const output = runHook(JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: "write a poem" }), [
      "--always",
    ]);
    expect(JSON.parse(output).hookSpecificOutput.additionalContext).toContain("Nix protocol enabled");
  });

  it("rejects unknown options", () => {
    expect(() => runHook("{}", ["--wat"])).toThrow();
  });
});
