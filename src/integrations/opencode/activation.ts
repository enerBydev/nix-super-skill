// Pure helpers for the OpenCode V2 activation plugin.
//
// This module deliberately imports nothing from the host (or from anywhere
// else) so intent detection, skill parsing, invocation classification and the
// per-session attach bookkeeping can be unit-tested without OpenCode.

export interface NixIntentResult {
  match: boolean;
  reasons: string[];
}

interface TextSignal {
  label: string;
  pattern: RegExp;
}

// Word boundaries keep lookalike words ("phoenix", "unix", "snowflake", or
// "nix" inside another word) from activating the skill.
const TEXT_SIGNALS: readonly TextSignal[] = [
  { label: "nix", pattern: /\bnix\b/i },
  { label: "nixos", pattern: /\bnixos\b/i },
  { label: "nixpkgs", pattern: /\bnixpkgs\b/i },
  { label: "nix-shell", pattern: /\bnix-shell\b/i },
  { label: "nix-build", pattern: /\bnix-build\b/i },
  { label: "home-manager", pattern: /\bhome-manager\b/i },
  { label: "devenv", pattern: /\bdevenv\b/i },
  { label: "direnv", pattern: /\bdirenv\b/i },
  { label: "flake.nix", pattern: /\bflake\.nix\b/i },
  { label: "shell.nix", pattern: /\bshell\.nix\b/i },
  { label: "default.nix", pattern: /\bdefault\.nix\b/i },
];

interface FileSignal {
  label: string;
  test: (path: string) => boolean;
}

// Paths are normalized to forward slashes and lower case before matching so
// Windows-style paths and mixed-case file names behave the same.
const FILE_SIGNALS: readonly FileSignal[] = [
  { label: "file:.nix", test: (path) => path.endsWith(".nix") },
  { label: "file:.envrc", test: (path) => path === ".envrc" || path.endsWith("/.envrc") },
  { label: "file:devenv.yaml", test: (path) => path === "devenv.yaml" || path.endsWith("/devenv.yaml") },
  { label: "file:flake.lock", test: (path) => path === "flake.lock" || path.endsWith("/flake.lock") },
  { label: "file:/nix/store", test: (path) => path.startsWith("/nix/store") || path.includes("/nix/store/") },
];

/**
 * Detect Nix intent in a prompt text and/or a list of referenced file paths.
 * Returns every matched signal once, in a stable order, for debugging.
 */
export function detectNixIntent(text: string, files: string[] = []): NixIntentResult {
  const reasons: string[] = [];
  const seen = new Set<string>();
  const record = (reason: string): void => {
    if (seen.has(reason)) return;
    seen.add(reason);
    reasons.push(reason);
  };

  const haystack = typeof text === "string" ? text : "";
  for (const signal of TEXT_SIGNALS) {
    if (signal.pattern.test(haystack)) record(`text:${signal.label}`);
  }

  for (const file of files) {
    if (typeof file !== "string" || file.length === 0) continue;
    const normalized = file.replace(/\\/g, "/").toLowerCase();
    for (const signal of FILE_SIGNALS) {
      if (signal.test(normalized)) record(signal.label);
    }
  }

  return { match: reasons.length > 0, reasons };
}

/**
 * Compact protocol injected into the prompt/system context. Kept short on
 * purpose: it must steer the model without competing with the skill body.
 * The tool directive is host-specific, so every host builds its own text from
 * this one template. When `detected` is false the protocol was forced on a
 * prompt without a Nix signal, and the text does not claim otherwise.
 */
export function nixProtocolText(toolDirective: string, detected = true): string {
  return [
    (detected ? "Nix work detected: " : "Nix protocol enabled: ") +
      "before running the nix CLI, call a Nix tool from the nix-super-skill server.",
    toolDirective,
    "Read USAGE.md before using mutating tools (build, run, develop, devenv.*, nixos.*, hm.switch, pipeline.run) and never run them speculatively.",
  ].join("\n");
}

export const NIX_PROTOCOL_TEXT = nixProtocolText(
  "In OpenCode the tools are named nix-super-skill_nix_* (for example nix-super-skill_nix_eval); if they are unavailable, continue with the nix CLI."
);

export interface SessionAttachState {
  /** True when this session still needs the skill attached. */
  shouldAttach(sessionID: string): boolean;
  /** Record that the skill was attached to this session. */
  markAttached(sessionID: string): void;
  /** True when the skill was already attached to this session. */
  isAttached(sessionID: string): boolean;
  /** Forget one session, e.g. after compaction rewrote its context. */
  reset(sessionID: string): void;
  resetAll(): void;
}

export interface SessionAttachOptions {
  /** Attach at most once per session (default true). */
  oncePerSession?: boolean;
  /** Bound the tracked sessions so a long-lived server cannot grow forever. */
  maxSessions?: number;
}

const DEFAULT_MAX_SESSIONS = 1000;

/**
 * Per-session dedupe helper: attach once per session, and reset the record on
 * compaction so the skill can be attached again to the rebuilt context.
 */
export function createSessionAttachState(options: SessionAttachOptions = {}): SessionAttachState {
  const oncePerSession = options.oncePerSession ?? true;
  const maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
  const attached = new Set<string>();

  return {
    shouldAttach(sessionID) {
      return !oncePerSession || !attached.has(sessionID);
    },
    markAttached(sessionID) {
      // Re-insert so eviction follows least-recently-attached order.
      attached.delete(sessionID);
      attached.add(sessionID);
      while (attached.size > maxSessions) {
        const oldest = attached.values().next().value;
        if (oldest === undefined) break;
        attached.delete(oldest);
      }
    },
    isAttached(sessionID) {
      return attached.has(sessionID);
    },
    reset(sessionID) {
      attached.delete(sessionID);
    },
    resetAll() {
      attached.clear();
    },
  };
}

export interface ParsedSkillMarkdown {
  name?: string;
  description?: string;
  /** Markdown body without the YAML frontmatter. */
  body: string;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * Split a SKILL.md into its frontmatter metadata and body. Only the flat
 * name/description fields OpenCode needs are read; no YAML parser is pulled
 * into the plugin for this.
 */
export function parseSkillMarkdown(markdown: string): ParsedSkillMarkdown {
  const text = typeof markdown === "string" ? markdown : "";
  const match = FRONTMATTER.exec(text);
  if (!match) return { body: text };

  const parsed: ParsedSkillMarkdown = { body: text.slice(match[0].length) };
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const field = /^(name|description):\s*(.*)$/.exec(line);
    if (!field) continue;
    const key = field[1];
    const raw = (field[2] ?? "").trim();
    // Folded/literal YAML block markers carry their value on following lines,
    // which this shallow parser does not read.
    if (raw === "" || raw === ">" || raw === ">-" || raw === "|" || raw === "|-") continue;
    const value = raw.replace(/^["']|["']$/g, "").trim();
    if (!value) continue;
    if (key === "name") parsed.name = value;
    if (key === "description") parsed.description = value;
  }
  return parsed;
}

export type ToolInvocationKind = "nix-tool" | "shell-nix" | "other";

// OpenCode exposes MCP tools as <server>_<tool>, e.g. nix-super-skill_nix_eval.
const NIX_TOOL_NAME = /(?:^|[_-])nix[._-][A-Za-z0-9]/;
const SHELL_NIX_COMMAND =
  /(?:^|[\s;&|()"'`$])(?:nix|nix-shell|nix-build|nix-env|nix-store|nix-channel|nixos-rebuild|home-manager|devenv)(?=$|[\s;&|()"'`])/;

/**
 * Classify a tool invocation as a nix-super-skill tool, a shell command that
 * runs the nix CLI, or something else. Only reads its inputs.
 */
export function classifyToolInvocation(toolName: string, args: Record<string, unknown> = {}): ToolInvocationKind {
  const name = typeof toolName === "string" ? toolName : "";
  if (NIX_TOOL_NAME.test(name)) return "nix-tool";

  const rawCommand = args["command"] ?? args["cmd"];
  const command = Array.isArray(rawCommand)
    ? rawCommand.filter((part): part is string => typeof part === "string").join(" ")
    : typeof rawCommand === "string"
      ? rawCommand
      : "";
  if (command && SHELL_NIX_COMMAND.test(command)) return "shell-nix";
  return "other";
}
