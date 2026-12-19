// Claude Code UserPromptSubmit hook adapter.
//
// Claude Code passes the event as JSON on stdin and reads stdout/exit code:
// https://code.claude.com/docs/en/hooks.md (UserPromptSubmit). This module is
// pure so the parsing and rendering are unit-testable; the CLI wires stdin to
// it. It never executes the prompt or any other user content.

import { detectNixIntent, nixProtocolText } from "../opencode/activation.js";

/**
 * The MCP tools in Claude Code use the mcp__<server>__<tool> form. Whether the
 * dot in nix.eval survives is unverified, so name the canonical tool and both
 * possible callable spellings instead of asserting one.
 */
export const CLAUDE_HOOK_TOOL_DIRECTIVE =
  "In Claude Code the tools are mcp__nix-super-skill__<tool> (for example nix.eval, which may appear as mcp__nix-super-skill__nix.eval or mcp__nix-super-skill__nix_eval; use the exact callable name shown by /mcp); if they are unavailable, continue with the nix CLI.";

export interface ClaudeHookInput {
  prompt: string;
  hookEventName?: string;
  cwd?: string;
  sessionId?: string;
}

/**
 * Parse the hook payload. Returns undefined for empty or invalid stdin so the
 * adapter can exit 0 silently instead of crashing or printing garbage.
 */
export function parseClaudeHookInput(raw: string): ClaudeHookInput | undefined {
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const input: ClaudeHookInput = { prompt: typeof record["prompt"] === "string" ? record["prompt"] : "" };
  if (typeof record["hook_event_name"] === "string") input.hookEventName = record["hook_event_name"];
  if (typeof record["cwd"] === "string") input.cwd = record["cwd"];
  if (typeof record["session_id"] === "string") input.sessionId = record["session_id"];
  return input;
}

export interface ClaudeHookOptions {
  /** Force the protocol for every prompt, regardless of intent detection. */
  always?: boolean;
  /** Environment override, defaulting to process.env. */
  env?: Record<string, string | undefined>;
}

/**
 * Build the additional context, or undefined when the hook should stay
 * silent. NIX_SUPER_SKILL_CLAUDE_HOOK=always forces the protocol and =never
 * disables it (an explicit --always still wins over =never).
 */
export function claudeHookContext(input: ClaudeHookInput, options: ClaudeHookOptions = {}): string | undefined {
  if (input.hookEventName !== undefined && input.hookEventName !== "UserPromptSubmit") return undefined;
  const env = options.env ?? process.env;
  const mode = env["NIX_SUPER_SKILL_CLAUDE_HOOK"];
  if (mode === "never" && options.always !== true) return undefined;
  const intent = detectNixIntent(input.prompt);
  const forced = options.always === true || mode === "always";
  if (!intent.match && !forced) return undefined;
  return nixProtocolText(CLAUDE_HOOK_TOOL_DIRECTIVE, intent.match);
}

/**
 * The exact stdout for a hook payload: one JSON object with additionalContext
 * nested under hookSpecificOutput (a top-level field is ignored by the host),
 * or undefined when there is nothing to add.
 */
export function claudeHookOutput(raw: string, options: ClaudeHookOptions = {}): string | undefined {
  const input = parseClaudeHookInput(raw);
  if (!input) return undefined;
  const context = claudeHookContext(input, options);
  if (!context) return undefined;
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context },
  });
}
