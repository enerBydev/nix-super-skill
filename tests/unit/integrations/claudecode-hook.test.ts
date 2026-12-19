import { describe, expect, it } from "vitest";
import {
  claudeHookContext,
  claudeHookOutput,
  parseClaudeHookInput,
} from "../../../src/integrations/claudecode/hook.js";
import { NIX_PROTOCOL_TEXT } from "../../../src/integrations/opencode/activation.js";

function payload(prompt: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    session_id: "abc123",
    transcript_path: "/home/user/.claude/projects/example/abc123.jsonl",
    cwd: "/home/user/project",
    permission_mode: "default",
    hook_event_name: "UserPromptSubmit",
    prompt,
    ...extra,
  });
}

describe("Claude Code UserPromptSubmit hook adapter", () => {
  it("parses the documented payload fields", () => {
    expect(parseClaudeHookInput(payload("hello"))).toEqual({
      prompt: "hello",
      hookEventName: "UserPromptSubmit",
      cwd: "/home/user/project",
      sessionId: "abc123",
    });
  });

  it("emits additionalContext nested under hookSpecificOutput", () => {
    const output = claudeHookOutput(payload("please eval a nix expression"));
    expect(output).toBeDefined();
    const parsed = JSON.parse(output!);
    expect(Object.keys(parsed)).toEqual(["hookSpecificOutput"]);
    expect(parsed.hookSpecificOutput.hookEventName).toBe("UserPromptSubmit");
    const context = parsed.hookSpecificOutput.additionalContext;
    expect(context).toContain("Nix work detected");
    expect(context).toContain("mcp__nix-super-skill__<tool>");
    expect(context).toContain("mcp__nix-super-skill__nix.eval");
    expect(context).toContain("mcp__nix-super-skill__nix_eval");
    expect(context).toContain("/mcp");
    expect(context).toContain("USAGE.md");
  });

  it("stays silent for unrelated prompts and lookalike words", () => {
    expect(claudeHookOutput(payload("write a react component"))).toBeUndefined();
    expect(claudeHookOutput(payload("fix the phoenix server on unix"))).toBeUndefined();
  });

  it("forces the protocol with --always or NIX_SUPER_SKILL_CLAUDE_HOOK=always, and never disables it", () => {
    const forced = claudeHookOutput(payload("hello"), { always: true });
    expect(JSON.parse(forced!).hookSpecificOutput.additionalContext).toContain("Nix protocol enabled");
    expect(claudeHookOutput(payload("hello"), { env: { NIX_SUPER_SKILL_CLAUDE_HOOK: "always" } })).toBeDefined();
    expect(claudeHookOutput(payload("nix build"), { env: { NIX_SUPER_SKILL_CLAUDE_HOOK: "never" } })).toBeUndefined();
  });

  it("pins precedence: --always beats the env var, which beats intent detection", () => {
    expect(claudeHookContext({ prompt: "hello" }, { env: {} })).toBeUndefined();
    expect(claudeHookContext({ prompt: "hello" }, { env: { NIX_SUPER_SKILL_CLAUDE_HOOK: "always" } })).toBeDefined();
    expect(
      claudeHookContext({ prompt: "nix build" }, { env: { NIX_SUPER_SKILL_CLAUDE_HOOK: "never" } })
    ).toBeUndefined();
    expect(
      claudeHookContext({ prompt: "nix build" }, { always: true, env: { NIX_SUPER_SKILL_CLAUDE_HOOK: "never" } })
    ).toBeDefined();
  });

  it("degrades cleanly on empty or invalid stdin", () => {
    for (const raw of ["", "   ", "not json", "[]", "null", "42", '{"prompt": 7}', '{"hooks": "x"}']) {
      expect(() => claudeHookOutput(raw)).not.toThrow();
      expect(claudeHookOutput(raw)).toBeUndefined();
    }
  });

  it("ignores other hook events", () => {
    expect(claudeHookOutput(payload("nix build", { hook_event_name: "PreToolUse" }))).toBeUndefined();
  });

  it("does not echo the prompt, so no user text is ever executed or replayed", () => {
    const prompt = "nix; rm -rf / # $(touch /tmp/pwned)";
    const parsed = JSON.parse(claudeHookOutput(payload(prompt))!);
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain("rm -rf");
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain("pwned");
  });

  it("leaves the OpenCode protocol text unchanged", () => {
    expect(NIX_PROTOCOL_TEXT).toContain("In OpenCode the tools are named nix-super-skill_nix_*");
    expect(NIX_PROTOCOL_TEXT).toContain("Nix work detected");
  });
});
