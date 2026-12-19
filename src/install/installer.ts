// Plug-and-play installation for host agents: copies the skill files and
// registers the MCP server in the host's own configuration format.

import { existsSync } from "node:fs";
import { chmod, copyFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  CLAUDE_COMMAND_MARKER,
  CLAUDE_SLASH_COMMANDS,
  claudeCommandFileName,
  renderClaudeCommand,
} from "../integrations/claudecode/slash-commands.js";

export const SKILL_ID = "nix-super-skill";

export type InstallHost = "opencode" | "claude" | "codex" | "gemini";
export type InstallScope = "global" | "project";

/** Every host accepted by --host, in help-text order. */
const INSTALL_HOSTS: readonly InstallHost[] = ["opencode", "claude", "codex", "gemini"];

export interface InstallOptions {
  host: InstallHost;
  scope: InstallScope;
  dryRun: boolean;
  force: boolean;
  /** Skip activation plugin registration; MCP registration still happens. */
  noPlugin?: boolean;
  /** Directory that project-scope installs write into. */
  cwd: string;
  home: string;
  /** Absolute path to the running CLI entry point (dist/cli.js). */
  cliPath: string;
  /** Node executable used to launch the MCP server. */
  execPath: string;
  /** Codex home for global installs; defaults to <home>/.codex. */
  codexHome?: string;
  /** XDG config base for OpenCode global installs; defaults to <home>/.config. */
  xdgConfigHome?: string;
  /** Claude Code config directory; defaults to <home>/.claude. */
  claudeConfigDir?: string;
  /** Register the Claude Code UserPromptSubmit hook; off by default. */
  claudeHook?: boolean;
  /**
   * Gemini config directory itself (the .gemini directory, not its parent).
   * Moves every Gemini file, including both MCP config files. Without it,
   * agy's MCP config is <home>/.gemini and the legacy CLI's files are
   * <geminiCliHome or home>/.gemini.
   */
  geminiConfigDir?: string;
  /**
   * Legacy gemini-cli home ($GEMINI_CLI_HOME); its settings.json and the other
   * legacy files are <geminiCliHome>/.gemini. agy ignores this variable.
   */
  geminiCliHome?: string;
}

export type ChangeAction = "created" | "updated" | "unchanged" | "skipped";

export interface InstallChange {
  path: string;
  action: ChangeAction;
  detail?: string;
}

export interface InstallReport {
  host: InstallHost;
  scope: InstallScope;
  dryRun: boolean;
  changes: InstallChange[];
}

export function formatReport(report: InstallReport): string {
  const lines = [
    report.dryRun
      ? "nix-super-skill install (dry run - nothing was written)"
      : "nix-super-skill install",
    "host: " + report.host + "  scope: " + report.scope,
  ];
  for (const change of report.changes) {
    const detail = change.detail ? " (" + change.detail + ")" : "";
    lines.push("  " + change.action.padEnd(9) + " " + change.path + detail);
  }
  if (report.dryRun) lines.push("Re-run without --dry-run to apply these changes.");
  return lines.join("\n");
}

export interface ParsedInstallArgs {
  host: InstallHost;
  scope: InstallScope;
  dryRun: boolean;
  force: boolean;
  noPlugin: boolean;
  claudeHook: boolean;
}

export function parseInstallArgs(args: string[]): ParsedInstallArgs {
  const parsed: ParsedInstallArgs = {
    host: "opencode",
    scope: "global",
    dryRun: false,
    force: false,
    noPlugin: false,
    claudeHook: false,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--host") {
      const value = args[index + 1];
      if (!INSTALL_HOSTS.includes(value as InstallHost)) {
        throw new Error("--host requires one of: " + INSTALL_HOSTS.join(", "));
      }
      parsed.host = value as InstallHost;
      index += 1;
    } else if (arg === "--global") {
      parsed.scope = "global";
    } else if (arg === "--project") {
      parsed.scope = "project";
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--no-plugin") {
      parsed.noPlugin = true;
    } else if (arg === "--claude-hook") {
      parsed.claudeHook = true;
    } else {
      throw new Error("Unknown install option: " + arg);
    }
  }
  if (parsed.claudeHook && parsed.host !== "claude") {
    throw new Error("--claude-hook requires --host claude");
  }
  return parsed;
}

/**
 * Locate the packaged skill files. An installed package ships them at the
 * package root; a checkout has them at the repository root, which is the
 * parent of dist/. Both resolve to dirname(cliPath)/..
 */
export async function resolveSkillSourceDir(
  cliPath: string,
  exists: (path: string) => boolean = existsSync
): Promise<string> {
  const packageRoot = resolve(dirname(cliPath), "..");
  if (exists(join(packageRoot, ".opencode", "skills", SKILL_ID, "SKILL.md"))) return packageRoot;
  throw new Error(
    "Cannot find the packaged skill files (.opencode/skills/" +
      SKILL_ID +
      "/SKILL.md) next to " +
      cliPath
  );
}

// --- JSON / JSONC / TOML text editing ---------------------------------------
// Configs are edited in place (only the relevant span changes) so comments,
// formatting and unrelated settings survive. New files are serialized.

interface JsonMember {
  keyOffset: number;
  value: JsonNode;
}

interface JsonNode {
  kind: "object" | "array" | "string" | "literal";
  start: number;
  end: number;
  value: unknown;
  members?: Map<string, JsonMember>;
  items?: JsonNode[];
}

interface ScannedJson {
  value: unknown;
  root: JsonNode;
  hasComments: boolean;
}

export interface JsonScanOptions {
  /** Accept trailing commas, as JSONC allows. Strict JSON rejects them. */
  allowTrailingCommas?: boolean;
}

/** Scan JSON/JSONC, keeping source offsets for every node. */
export function scanJson(text: string, options: JsonScanOptions = {}): ScannedJson {
  let index = 0;
  let hasComments = false;
  const skipTrivia = (): void => {
    for (;;) {
      const char = text[index];
      if (char === " " || char === "\t" || char === "\n" || char === "\r") {
        index += 1;
      } else if (char === "/" && text[index + 1] === "/") {
        hasComments = true;
        const end = text.indexOf("\n", index);
        index = end === -1 ? text.length : end + 1;
      } else if (char === "/" && text[index + 1] === "*") {
        hasComments = true;
        const end = text.indexOf("*/", index + 2);
        if (end === -1) throw new Error("Unterminated block comment");
        index = end + 2;
      } else {
        return;
      }
    }
  };
  const parseValue = (): JsonNode => {
    skipTrivia();
    const start = index;
    const char = text[index];
    if (char === "{") {
      index += 1;
      const members = new Map<string, JsonMember>();
      const object: Record<string, unknown> = {};
      const node = (): JsonNode => ({ kind: "object", start, end: index, value: object, members });
      skipTrivia();
      if (text[index] === "}") {
        index += 1;
        return node();
      }
      for (;;) {
        skipTrivia();
        const keyOffset = index;
        const keyNode = parseValue();
        if (keyNode.kind !== "string") throw new Error("Object keys must be strings at offset " + keyOffset);
        const key = keyNode.value as string;
        skipTrivia();
        if (text[index] !== ":") throw new Error("Expected ':' at offset " + index);
        index += 1;
        const value = parseValue();
        members.set(key, { keyOffset, value });
        object[key] = value.value;
        skipTrivia();
        if (text[index] === ",") {
          index += 1;
          skipTrivia();
          if (options.allowTrailingCommas && text[index] === "}") {
            index += 1;
            return node();
          }
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return node();
        }
        throw new Error("Expected ',' or '}' at offset " + index);
      }
    }
    if (char === "[") {
      index += 1;
      const items: JsonNode[] = [];
      const node = (): JsonNode => ({ kind: "array", start, end: index, value: items.map((item) => item.value), items });
      skipTrivia();
      if (text[index] === "]") {
        index += 1;
        return node();
      }
      for (;;) {
        items.push(parseValue());
        skipTrivia();
        if (text[index] === ",") {
          index += 1;
          skipTrivia();
          if (options.allowTrailingCommas && text[index] === "]") {
            index += 1;
            return node();
          }
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return node();
        }
        throw new Error("Expected ',' or ']' at offset " + index);
      }
    }
    if (char === '"') {
      index += 1;
      while (index < text.length && text[index] !== '"') {
        index += text[index] === "\\" ? 2 : 1;
      }
      if (index >= text.length) throw new Error("Unterminated string");
      index += 1;
      return { kind: "string", start, end: index, value: JSON.parse(text.slice(start, index)) };
    }
    while (index < text.length && /[-+0-9.eEa-zA-Z]/.test(text[index]!)) index += 1;
    if (index === start) throw new Error("Unexpected character at offset " + index);
    return { kind: "literal", start, end: index, value: JSON.parse(text.slice(start, index)) };
  };
  const root = parseValue();
  skipTrivia();
  if (index !== text.length) throw new Error("Trailing content at offset " + index);
  return { value: root.value, root, hasComments };
}

export function parseJsonc<T = unknown>(text: string, options: JsonScanOptions = {}): T {
  return scanJson(text, options).value as T;
}

function member(node: JsonNode | undefined, key: string): JsonNode | undefined {
  return node?.kind === "object" ? node.members?.get(key)?.value : undefined;
}

function detectIndentUnit(text: string): string {
  const match = /^([ \t]+)"/m.exec(text);
  if (!match) return "  ";
  return match[1]!.includes("\t") ? "\t" : " ".repeat(Math.min(match[1]!.length, 8));
}

function lineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const match = /^[ \t]*/.exec(text.slice(lineStart));
  return match ? match[0] : "";
}

function prettyEntry(value: unknown, innerIndent: string): string {
  return JSON.stringify(value, null, 2).replace(/\n/g, "\n" + innerIndent);
}

/** Insert a member into an object node, or replace it when it exists. */
/** Insert a member into an object node, or replace it when it exists. */
function setObjectMember(
  text: string,
  node: JsonNode,
  key: string,
  value: unknown,
  unit: string
): { text: string; changed: boolean } {
  if (node.kind !== "object") throw new Error("Expected a JSON object at offset " + node.start);
  const existing = node.members?.get(key)?.value;
  if (existing) {
    if (JSON.stringify(existing.value) === JSON.stringify(value)) return { text, changed: false };
    const indent = lineIndentAt(text, existing.start);
    return {
      text: text.slice(0, existing.start) + prettyEntry(value, indent) + text.slice(existing.end),
      changed: true,
    };
  }
  const closing = node.end - 1;
  const objectIndent = lineIndentAt(text, node.start);
  const innerIndent = objectIndent + unit;
  const hasMembers = (node.members?.size ?? 0) > 0;
  const entry = JSON.stringify(key) + ": " + prettyEntry(value, innerIndent);
  if (hasMembers) {
    // Anchor on the end of the last member's VALUE, not on the last
    // non-whitespace character: a comment may follow the value, and a comma
    // placed after a // comment would be swallowed by it. Only a real comma
    // outside comments counts as an existing separator (a comma inside
    // "// keep this server," does not).
    let lastValueEnd = -1;
    for (const memberNode of node.members?.values() ?? []) {
      lastValueEnd = Math.max(lastValueEnd, memberNode.value.end);
    }
    let separator: number | undefined;
    for (let index = lastValueEnd; index < closing; index += 1) {
      if (text[index] === "/" && text[index + 1] === "/") {
        const end = text.indexOf("\n", index);
        if (end === -1 || end >= closing) break;
        index = end;
      } else if (text[index] === "/" && text[index + 1] === "*") {
        const end = text.indexOf("*/", index + 2);
        if (end === -1 || end >= closing) break;
        index = end + 1;
      } else if (text[index] === ",") {
        separator = index;
        break;
      }
    }
    // Insert after the value (adding the comma) or after the existing comma,
    // leaving any trailing comment in place after the new member.
    const insertAt = separator === undefined ? lastValueEnd : separator + 1;
    const prefix = separator === undefined ? "," : "";
    return {
      text: text.slice(0, insertAt) + prefix + "\n" + innerIndent + entry + text.slice(insertAt),
      changed: true,
    };
  }
  const insertion = "\n" + innerIndent + entry + "\n" + objectIndent;
  return { text: text.slice(0, closing) + insertion + text.slice(closing), changed: true };
}

interface JsonMergeOptions {
  /** Treat the input as JSONC (comments and trailing commas). */
  jsonc?: boolean;
}

/** Keep fields the installer does not manage and overlay the ones it does. */
function mergeServerEntry(existing: unknown, managed: Record<string, unknown>): Record<string, unknown> {
  const base =
    existing !== null && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  // The managed entry always registers a local stdio server. A remote
  // selector left from an earlier registration would keep pointing the host
  // at the old server (Gemini picks httpUrl > url > command), so drop both.
  // Everything else (env, cwd, disabled, includeTools...) is preserved.
  delete base["url"];
  delete base["httpUrl"];
  return { ...base, ...managed };
}

function verifyServerEntry(
  text: string,
  path: string[],
  managed: Record<string, unknown>,
  options: JsonMergeOptions
): void {
  let node: unknown = parseJsonc(text, { allowTrailingCommas: options.jsonc });
  for (const key of path) {
    if (node === null || typeof node !== "object") {
      throw new Error("MCP config merge verification failed: missing " + path.join("."));
    }
    node = (node as Record<string, unknown>)[key];
  }
  if (node === null || typeof node !== "object") {
    throw new Error("MCP config merge verification failed: missing " + path.join("."));
  }
  for (const [key, expected] of Object.entries(managed)) {
    if (JSON.stringify((node as Record<string, unknown>)[key]) !== JSON.stringify(expected)) {
      throw new Error("MCP config merge verification failed for " + [...path, key].join("."));
    }
  }
}

/**
 * Merge mcp.servers.<name> into an OpenCode config, preserving everything
 * else, including entry fields the installer does not manage (disabled,
 * enabled). Existing JSONC comments and formatting are kept because only the
 * relevant span is edited.
 */
export function mergeOpenCodeConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>,
  options: JsonMergeOptions = {}
): { content: string; changed: boolean } {
  const scanned = scanJson(text, { allowTrailingCommas: options.jsonc });
  const unit = detectIndentUnit(text);
  const mcp = member(scanned.root, "mcp");
  const servers = member(mcp, "servers");
  const merged = mergeServerEntry(servers?.members?.get(serverName)?.value.value, serverEntry);
  const result = servers
    ? setObjectMember(text, servers, serverName, merged, unit)
    : mcp
      ? setObjectMember(text, mcp, "servers", { [serverName]: merged }, unit)
      : setObjectMember(text, scanned.root, "mcp", { servers: { [serverName]: merged } }, unit);
  if (result.changed) verifyServerEntry(result.text, ["mcp", "servers", serverName], serverEntry, options);
  return { content: result.text, changed: result.changed };
}

/**
 * Merge mcpServers.<name> into a strict-JSON config that uses the standard
 * mcpServers object (Claude Code and Gemini CLI).
 */
function mergeMcpServersConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>
): { content: string; changed: boolean } {
  const scanned = scanJson(text);
  const unit = detectIndentUnit(text);
  const servers = member(scanned.root, "mcpServers");
  const merged = mergeServerEntry(servers?.members?.get(serverName)?.value.value, serverEntry);
  const result = servers
    ? setObjectMember(text, servers, serverName, merged, unit)
    : setObjectMember(text, scanned.root, "mcpServers", { [serverName]: merged }, unit);
  if (result.changed) verifyServerEntry(result.text, ["mcpServers", serverName], serverEntry, {});
  return { content: result.text, changed: result.changed };
}

/**
 * Scan a Claude Code JSON file strictly. Claude Code documents settings files
 * as strict JSON, so comments and trailing commas are rejected with an
 * actionable message instead of being rewritten into something the host may
 * not parse. Only the Claude path uses this; OpenCode keeps JSONC support.
 */
function scanStrictClaudeJson(text: string): ScannedJson {
  let scanned: ScannedJson;
  try {
    scanned = scanJson(text);
  } catch (error) {
    // If the file parses once trailing commas are allowed, that was the only
    // problem; report it instead of a bare offset.
    try {
      scanJson(text, { allowTrailingCommas: true });
      throw new Error("trailing commas are not allowed in Claude Code JSON configuration; remove them and re-run");
    } catch (retryError) {
      if (retryError instanceof Error && retryError.message.includes("trailing commas are not allowed")) {
        throw retryError;
      }
      throw error;
    }
  }
  if (scanned.hasComments) {
    throw new Error("comments are not allowed in Claude Code JSON configuration; remove them and re-run");
  }
  return scanned;
}

/**
 * Merge mcpServers.<name> into a Claude Code .mcp.json / ~/.claude.json.
 * The input must be strict JSON: the docs only promise strict JSON and are
 * silent about JSONC for these files.
 */
export function mergeClaudeConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>
): { content: string; changed: boolean } {
  scanStrictClaudeJson(text);
  return mergeMcpServersConfig(text, serverName, serverEntry);
}

/**
 * Merge mcpServers.<name> into a Gemini JSON config: settings.json (read by
 * the legacy @google/gemini-cli) or config/mcp_config.json (read by agy, the
 * current Gemini agent CLI). Both are strict JSON (no JSONC) - agy rejects
 * comments with a parse error - so a file with comments or trailing commas is
 * rejected before any edit: the comments are the user's content and must not
 * be silently stripped.
 */
export function mergeGeminiConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>
): { content: string; changed: boolean } {
  try {
    JSON.parse(text);
  } catch (error) {
    throw new Error(
      "Gemini JSON configuration must be strict JSON; comments or trailing commas are not supported by the Gemini CLIs - " +
        "remove them or move them to a JSONC-capable host (" +
        (error instanceof Error ? error.message : String(error)) +
        ")"
    );
  }
  return mergeMcpServersConfig(text, serverName, serverEntry);
}

/** Claude Code commands live next to the config: <config dir>/commands. */
function claudeCommandsDir(options: InstallOptions): string {
  return join(hostRoot(options), "commands");
}

/** POSIX shell quoting for hook commands, which Claude Code runs in a shell. */
export function shellQuote(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return "'" + value.split("'").join("'\\''") + "'";
}

/** The command Claude Code runs for the UserPromptSubmit hook. */
export function claudeHookCommand(execPath: string, cliPath: string): string {
  return [shellQuote(execPath), shellQuote(cliPath), "claude-hook"].join(" ");
}

/**
 * Our hook handler is the one that launches the claude-hook adapter from a
 * CLI entry, for example:
 *   "/usr/bin/node" "/pkg/dist/cli.js" claude-hook
 * The absolute path can change after an upgrade, so match the shape (a
 * cli.js or nix-super-skill launcher, then claude-hook) instead. A handler
 * that merely mentions the word claude-hook is somebody else's and is kept.
 */
function isManagedClaudeHook(handler: unknown): boolean {
  if (handler === null || typeof handler !== "object" || Array.isArray(handler)) return false;
  const command = (handler as Record<string, unknown>)["command"];
  if (typeof command !== "string") return false;
  const launcher = String.raw`(?:"[^"]*cli\.js"|'[^']*cli\.js'|[^\s"']*cli\.js|"[^"]*nix-super-skill"|'[^']*nix-super-skill'|[^\s"']*nix-super-skill)`;
  return new RegExp("(?:^|\\s)" + launcher + String.raw`\s+claude-hook(?:\s+--always)?\s*$`).test(command);
}

/**
 * Merge the nix-super-skill UserPromptSubmit hook into a Claude Code
 * settings.json. Everything else is preserved: only the hooks.UserPromptSubmit
 * value is rewritten, and only when it changes. A previous handler of ours is
 * replaced instead of duplicated (even when the CLI path moved), and other
 * hooks and matcher groups are kept, so re-installing is idempotent.
 */
export function mergeClaudeSettings(text: string, hookCommand: string): MergeResult {
  const scanned = scanStrictClaudeJson(text);
  const unit = detectIndentUnit(text);
  if (scanned.value === null || typeof scanned.value !== "object" || Array.isArray(scanned.value)) {
    throw new Error("settings.json must contain a JSON object");
  }
  const settings = scanned.value as Record<string, unknown>;
  const hooksValue = settings["hooks"];
  if (hooksValue !== undefined && (hooksValue === null || typeof hooksValue !== "object" || Array.isArray(hooksValue))) {
    throw new Error("hooks must be a JSON object");
  }
  const hooks = (hooksValue ?? {}) as Record<string, unknown>;
  const currentValue = hooks["UserPromptSubmit"];
  if (currentValue !== undefined && !Array.isArray(currentValue)) {
    throw new Error("hooks.UserPromptSubmit must be a JSON array");
  }
  const current = (currentValue ?? []) as unknown[];

  const kept: unknown[] = [];
  for (const group of current) {
    if (group === null || typeof group !== "object" || Array.isArray(group)) {
      kept.push(group);
      continue;
    }
    const handlers = (group as Record<string, unknown>)["hooks"];
    if (!Array.isArray(handlers)) {
      kept.push(group);
      continue;
    }
    const remaining = handlers.filter((handler) => !isManagedClaudeHook(handler));
    if (remaining.length === handlers.length) {
      kept.push(group);
    } else if (remaining.length === 0 && Object.keys(group).length === 1) {
      continue;
    } else {
      kept.push({ ...(group as Record<string, unknown>), hooks: remaining });
    }
  }
  const next = [...kept, { hooks: [{ type: "command", command: hookCommand, timeout: 10 }] }];
  if (JSON.stringify(next) === JSON.stringify(current)) return { content: text, changed: false };

  const result =
    hooksValue === undefined
      ? setObjectMember(text, scanned.root, "hooks", { UserPromptSubmit: next }, unit)
      : setObjectMember(text, member(scanned.root, "hooks")!, "UserPromptSubmit", next, unit);

  const verified = scanJson(result.text).value as Record<string, unknown> | null;
  const verifiedHooks = verified?.["hooks"] as Record<string, unknown> | undefined;
  if (JSON.stringify(verifiedHooks?.["UserPromptSubmit"]) !== JSON.stringify(next)) {
    throw new Error("settings.json hook merge verification failed");
  }
  return { content: result.text, changed: true };
}

/**
 * Write a generated command file unless the user owns that file name. Files
 * with our marker are managed and refreshed; anything else is left alone.
 */
export function mergeManagedCommand(current: string | undefined, content: string): MergeResult {
  if (current === undefined) return { content, changed: true };
  if (current === content) return { content, changed: false };
  if (!current.includes(CLAUDE_COMMAND_MARKER)) {
    return { content: current, changed: false, skipped: "not a nix-super-skill command file; left untouched" };
  }
  return { content, changed: true };
}


function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Dotted TOML key: bare or quoted segments separated by dots. */
const TOML_KEY = String.raw`(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*`;
const TOML_KEY_VALUE = new RegExp("^(" + TOML_KEY + ")\\s*=\\s*(.*)$");

interface TomlHeader {
  line: number;
  segments: string[];
  identity: string;
  array: boolean;
}

function identityOf(segments: string[]): string {
  return JSON.stringify(segments);
}

/**
 * Parse TOML key syntax. Quoted parts stay a single segment, so
 * ["a.b"] is one key while [a.b] and ["a"."b"] are two.
 */
function parseTomlKey(raw: string, lineNumber: number): string[] {
  const segments: string[] = [];
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === " " || char === "\t" || char === ".") {
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      let end = index + 1;
      let value = "";
      while (end < raw.length && raw[end] !== char) {
        if (char === '"' && raw[end] === "\\") {
          value += raw[end + 1] ?? "";
          end += 2;
          continue;
        }
        value += raw[end];
        end += 1;
      }
      if (end >= raw.length) throw new Error("unterminated quoted TOML key on line " + lineNumber + ": " + raw);
      segments.push(value);
      index = end + 1;
      continue;
    }
    const match = /^[A-Za-z0-9_-]+/.exec(raw.slice(index));
    if (!match) throw new Error("invalid TOML key on line " + lineNumber + ": " + raw);
    segments.push(match[0]);
    index += match[0].length;
  }
  if (segments.length === 0) throw new Error("empty TOML key on line " + lineNumber);
  return segments;
}

function parseTomlHeader(line: string, lineNumber: number): TomlHeader | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[")) return undefined;
  const array = trimmed.startsWith("[[");
  const match = array
    ? /^\[\[([^\[\]]+)\]\]\s*(?:#.*)?$/.exec(trimmed)
    : /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
  if (!match) throw new Error("invalid TOML table header on line " + lineNumber + ": " + trimmed);
  const segments = parseTomlKey(match[1]!, lineNumber);
  return { line: lineNumber, segments, identity: identityOf(segments), array };
}

/** Track bracket depth of a TOML value so multi-line arrays are not misread. */
function scanTomlValue(text: string, initialDepth: number): number {
  let depth = initialDepth;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === "\\" && quote === '"') index += 1;
      else if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "[" || char === "{") {
      depth += 1;
    } else if (char === "]" || char === "}") {
      depth -= 1;
    } else if (char === "#") {
      break;
    }
  }
  return depth;
}

interface TomlStructure {
  headers: TomlHeader[];
  /** Root-level key paths defined before any table header. */
  rootKeys: string[][];
}

/**
 * Minimal TOML structure validation: every line must be a table header, a
 * key/value pair, a comment or blank; tables may not repeat; keys may not
 * repeat within a table; values must be present and balanced. This is not a
 * full TOML parser, but it rejects the malformed or conflicting files that
 * would make a merge unsafe.
 */
function inspectCodexToml(text: string): TomlStructure {
  const headers: TomlHeader[] = [];
  const rootKeys: string[][] = [];
  const tables = new Set<string>();
  const arrays = new Set<string>();
  const keys = new Set<string>();
  let inTable = false;
  let depth = 0;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const lineNumber = index + 1;
    if (depth > 0) {
      depth = scanTomlValue(line, depth);
      if (depth < 0) throw new Error("unbalanced TOML value on line " + lineNumber);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) {
      const header = parseTomlHeader(line, lineNumber)!;
      headers.push(header);
      inTable = true;
      keys.clear();
      if (header.array) {
        if (tables.has(header.identity)) {
          throw new Error("[[ " + header.segments.join(".") + " ]] on line " + lineNumber + " conflicts with a table of the same name");
        }
        arrays.add(header.identity);
      } else {
        if (tables.has(header.identity)) {
          throw new Error("duplicate TOML table [" + header.segments.join(".") + "] on line " + lineNumber);
        }
        if (arrays.has(header.identity)) {
          throw new Error("[" + header.segments.join(".") + "] on line " + lineNumber + " conflicts with an array of tables");
        }
        tables.add(header.identity);
      }
      continue;
    }
    const match = TOML_KEY_VALUE.exec(trimmed);
    if (!match) throw new Error("invalid TOML line " + lineNumber + ": " + trimmed);
    const segments = parseTomlKey(match[1]!, lineNumber);
    const value = match[2]!;
    if (value.trim() === "" || value.trim().startsWith("#")) {
      throw new Error("missing TOML value on line " + lineNumber + ": " + trimmed);
    }
    const keyIdentity = identityOf(segments);
    if (keys.has(keyIdentity)) throw new Error("duplicate TOML key on line " + lineNumber + ": " + match[1]);
    keys.add(keyIdentity);
    if (!inTable) rootKeys.push(segments);
    depth = scanTomlValue(value, 0);
    if (depth < 0) throw new Error("unbalanced TOML value on line " + lineNumber + ": " + trimmed);
  }
  if (depth > 0) throw new Error("unterminated TOML value at end of file");
  return { headers, rootKeys };
}

export function validateCodexToml(text: string): void {
  inspectCodexToml(text);
}

/** Lines of a table body (header excluded). */
function tableBody(lines: string[], headers: TomlHeader[], header: TomlHeader): string[] {
  const next = headers.find((candidate) => candidate.line > header.line);
  return lines.slice(header.line, next ? next.line - 1 : lines.length);
}

/** Drop command/args assignments (quoted or not), including multi-line values. */
function withoutManagedKeys(body: string[]): string[] {
  const kept: string[] = [];
  let depth = 0;
  let dropping = false;
  for (const line of body) {
    if (depth > 0) {
      depth = scanTomlValue(line, depth);
      if (!dropping) kept.push(line);
      if (depth === 0) dropping = false;
      continue;
    }
    const match = TOML_KEY_VALUE.exec(line.trim());
    if (!match) {
      kept.push(line);
      continue;
    }
    const segments = parseTomlKey(match[1]!, 0);
    depth = scanTomlValue(match[2]!, 0);
    const managed = segments[0] === "command" || segments[0] === "args";
    if (managed) {
      dropping = depth > 0;
      continue;
    }
    kept.push(line);
  }
  return kept;
}

/**
 * Merge the [mcp_servers.<id>] table into a Codex config.toml, preserving all
 * other tables and comments. The table is matched by parsed key segments (so
 * ["mcp_servers.nix-super-skill"] is a different identity than
 * [mcp_servers."nix-super-skill"]) and rewritten in a normalized form, so it
 * is never duplicated. The merged result is validated before it is returned;
 * an unsafe file throws instead of being rewritten.
 */
export function mergeCodexToml(
  text: string,
  serverName: string,
  command: string,
  args: string[]
): { content: string; changed: boolean } {
  const structure = inspectCodexToml(text);
  const target = identityOf(["mcp_servers", serverName]);
  for (const key of structure.rootKeys) {
    if (key[0] === "mcp_servers" && key.length > 1) {
      throw new Error(
        "mcp_servers is defined as a root-level key (" + key.join(".") + "); convert it to [mcp_servers.<name>] tables first"
      );
    }
    if (identityOf(key) === identityOf(["mcp_servers"])) {
      throw new Error("mcp_servers is defined as a root-level key; convert it to [mcp_servers.<name>] tables first");
    }
  }
  const lines = text.split(/\r?\n/);
  const parent = structure.headers.find((header) => header.identity === identityOf(["mcp_servers"]) && !header.array);
  if (parent) {
    for (const line of tableBody(lines, structure.headers, parent)) {
      const match = TOML_KEY_VALUE.exec(line.trim());
      if (!match) continue;
      const segments = parseTomlKey(match[1]!, 0);
      if (segments[0] === serverName) {
        throw new Error(
          serverName + " is defined under [mcp_servers]; move it to its own [mcp_servers." + serverName + "] table first"
        );
      }
    }
  }

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const blockLines = [
    "[mcp_servers." + serverName + "]",
    "command = " + tomlString(command),
    "args = [" + args.map(tomlString).join(", ") + "]",
  ];
  const existing = structure.headers.find((header) => header.identity === target && !header.array);
  if (!existing) {
    const prefix = text.length === 0 ? "" : text.endsWith("\n") ? eol : eol + eol;
    const content = text + prefix + blockLines.join(eol) + eol;
    validateCodexToml(content);
    return { content, changed: true };
  }

  const section = tableBody(lines, structure.headers, existing);
  let lastContent = section.length - 1;
  while (lastContent >= 0 && section[lastContent]!.trim() === "") lastContent -= 1;
  const trailingBlank = section.slice(lastContent + 1);
  const body = section.slice(0, lastContent + 1);
  const extras = withoutManagedKeys(body);
  if ([...blockLines.slice(1), ...extras].join(eol) === body.join(eol)) {
    return { content: text, changed: false };
  }
  const content = [
    ...lines.slice(0, existing.line - 1),
    ...blockLines,
    ...extras,
    ...trailingBlank,
    ...lines.slice(existing.line + section.length),
  ].join(eol);
  validateCodexToml(content);
  const merged = inspectCodexToml(content).headers.filter((header) => header.identity === target && !header.array);
  if (merged.length !== 1) {
    throw new Error("merged TOML would contain " + merged.length + " [mcp_servers." + serverName + "] tables");
  }
  return { content, changed: true };
}// --- Planning ---------------------------------------------------------------

interface SkillCopy {
  from: string;
  to: string;
  /**
   * Managed artifacts (the activation plugin) are refreshed whenever the
   * packaged content differs, with a .bak backup: they must stay
   * version-locked to the CLI that installed them. Skill files keep the
   * conservative --force behavior because users may customize them.
   */
  managed?: boolean;
}

/** Result of merging one managed file. A skipped file is owned by the user. */
export interface MergeResult {
  content: string;
  changed: boolean;
  /** Set when the existing file must not be touched. */
  skipped?: string;
}

interface PlannedConfig {
  path: string;
  backup: boolean;
  merge: (current: string | undefined) => MergeResult;
}

interface InstallPlan {
  files: SkillCopy[];
  configs: PlannedConfig[];
}

/** OpenCode's global config directory: $XDG_CONFIG_HOME/opencode. */
function openCodeConfigRoot(options: InstallOptions): string {
  return join(options.xdgConfigHome ?? join(options.home, ".config"), "opencode");
}

/** Claude Code's config directory: $CLAUDE_CONFIG_DIR, else ~/.claude. */
function claudeConfigRoot(options: InstallOptions): string {
  return options.claudeConfigDir ?? join(options.home, ".claude");
}

/**
 * Directory agy reads its user-level MCP config from
 * (<dir>/config/mcp_config.json). agy 1.6.1 ignores GEMINI_CLI_HOME and reads
 * ~/.gemini (observed with `agy mcp list`), so only geminiConfigDir moves it.
 */
function agyConfigRoot(options: InstallOptions): string {
  return options.geminiConfigDir ?? join(options.home, ".gemini");
}

/**
 * Directory the legacy @google/gemini-cli reads settings.json from. It treats
 * GEMINI_CLI_HOME as the home directory and appends .gemini
 * (packages/core/src/utils/paths.ts and config/storage.ts), so the env var
 * points at the parent while the geminiConfigDir option is the .gemini
 * directory itself.
 */
function geminiConfigRoot(options: InstallOptions): string {
  if (options.geminiConfigDir) return options.geminiConfigDir;
  return join(options.geminiCliHome ?? options.home, ".gemini");
}

function hostRoot(options: InstallOptions): string {
  if (options.host === "opencode") {
    return options.scope === "global" ? openCodeConfigRoot(options) : join(options.cwd, ".opencode");
  }
  if (options.host === "claude") {
    return options.scope === "global" ? claudeConfigRoot(options) : join(options.cwd, ".claude");
  }
  if (options.host === "gemini") {
    return options.scope === "global" ? geminiConfigRoot(options) : join(options.cwd, ".gemini");
  }
  return options.scope === "global"
    ? options.codexHome ?? join(options.home, ".codex")
    : join(options.cwd, ".codex");
}

function skillDir(options: InstallOptions): string {
  return join(hostRoot(options), "skills", SKILL_ID);
}

function openCodeConfigPath(options: InstallOptions): string {
  const base = options.scope === "global" ? openCodeConfigRoot(options) : options.cwd;
  const jsonc = join(base, "opencode.jsonc");
  if (existsSync(jsonc) && !existsSync(join(base, "opencode.json"))) return jsonc;
  return join(base, "opencode.json");
}

const AGENTS_BEGIN = "<!-- nix-super-skill:begin -->";
const AGENTS_END = "<!-- nix-super-skill:end -->";

export interface BlockMarkers {
  begin: string;
  end: string;
}

const LEGACY_MARKERS: BlockMarkers = { begin: AGENTS_BEGIN, end: AGENTS_END };

/**
 * Project-scope OpenCode and Codex installs share the project root AGENTS.md,
 * so each host owns its own block instead of replacing the other's. Codex
 * keeps the original markers: released installs already wrote them, and a
 * host-specific marker would orphan those blocks.
 */
export function markersFor(host: InstallHost): BlockMarkers {
  if (host === "codex") return LEGACY_MARKERS;
  return {
    begin: "<!-- nix-super-skill:begin:" + host + " -->",
    end: "<!-- nix-super-skill:end:" + host + " -->",
  };
}

/** Instructions file written for a host. */
function instructionsPath(options: InstallOptions): string {
  if (options.host === "opencode") {
    // OpenCode loads <config dir>/AGENTS.md globally and every AGENTS.md
    // from the workspace up to the project root.
    return options.scope === "global" ? join(openCodeConfigRoot(options), "AGENTS.md") : join(options.cwd, "AGENTS.md");
  }
  if (options.host === "claude") {
    return options.scope === "global" ? join(claudeConfigRoot(options), "CLAUDE.md") : join(options.cwd, "CLAUDE.md");
  }
  if (options.host === "gemini") {
    // Gemini reads ~/.gemini/GEMINI.md and GEMINI.md from the workspace up.
    return options.scope === "global" ? join(geminiConfigRoot(options), "GEMINI.md") : join(options.cwd, "GEMINI.md");
  }
  // Codex discovers AGENTS.md at the project root; config.toml stays in .codex.
  return options.scope === "global" ? join(hostRoot(options), "AGENTS.md") : join(options.cwd, "AGENTS.md");
}

export function toolFirstDirective(host: InstallHost): string {
  const name =
    host === "opencode"
      ? "nix-super-skill_nix_* (for example nix-super-skill_nix_eval)"
      : host === "claude"
        ? "mcp__nix-super-skill__<tool> (for example nix.eval, which may appear as mcp__nix-super-skill__nix.eval or mcp__nix-super-skill__nix_eval; use the exact callable name shown by /mcp)"
        : host === "gemini"
          ? "mcp_nix-super-skill_nix.* (for example mcp_nix-super-skill_nix.eval)"
          : "nix.* (for example nix.eval)";
  return (
    "For Nix work, call a Nix tool before running the nix CLI: the tools are " +
    name +
    ". Use the CLI only when no tool covers the operation or the command is interactive, and say why."
  );
}

export function instructionsBlock(host: InstallHost, skillDirectory: string): string {
  const markers = markersFor(host);
  return [
    markers.begin,
    "## Nix Super Skill",
    "",
    toolFirstDirective(host),
    "",
    "The skill instructions are at:",
    "",
    "- " + join(skillDirectory, "SKILL.md"),
    "- " + join(skillDirectory, "USAGE.md"),
    markers.end,
  ].join("\n");
}

/** Backwards-compatible Codex block. */
export function codexAgentsBlock(skillDirectory: string): string {
  return instructionsBlock("codex", skillDirectory);
}

function countOccurrences(text: string, needle: string): number {
  let count = 0;
  for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + needle.length)) {
    count += 1;
  }
  return count;
}

export function mergeManagedBlock(
  text: string,
  block: string,
  label = "AGENTS.md",
  markers: BlockMarkers = LEGACY_MARKERS
): { content: string; changed: boolean } {
  const begins = countOccurrences(text, markers.begin);
  const ends = countOccurrences(text, markers.end);
  if (begins !== ends) {
    throw new Error(
      label + " has " + begins + " begin and " + ends + " end markers for the nix-super-skill block; fix or remove them first"
    );
  }
  if (begins > 1) {
    throw new Error(label + " has " + begins + " nix-super-skill blocks; keep exactly one");
  }
  if (begins === 1) {
    const start = text.indexOf(markers.begin);
    const end = text.indexOf(markers.end);
    if (end < start) {
      throw new Error(label + " has an end marker before the begin marker for the nix-super-skill block");
    }
    const updated = text.slice(0, start) + block + text.slice(end + markers.end.length);
    return { content: updated, changed: updated !== text };
  }
  const prefix = text.length === 0 ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return { content: text + prefix + block + "\n", changed: true };
}

/**
 * OpenCode V2 loads plugins from `plugins/` directories: direct .ts/.js files
 * and immediate package directories, under the global config directory
 * (~/.config/opencode/plugins) and the project .opencode/plugins. Verified
 * against opencode v2.4.3 with an isolated HOME.
 */
function openCodePluginDir(options: InstallOptions): string {
  return join(hostRoot(options), "plugins", SKILL_ID);
}

/** Entry re-export: a plugin directory loads its root server/index module. */
function pluginEntrySource(): string {
  return [
    "// Generated by nix-super-skill install. Do not edit; re-run install instead.",
    'export { default } from "./dist/integrations/opencode/plugin.js";',
    "",
  ].join("\n");
}

function pluginCopies(options: InstallOptions, sourceDir: string): SkillCopy[] {
  const pluginDir = openCodePluginDir(options);
  const integration = join("integrations", "opencode");
  return [
    {
      from: join(sourceDir, "dist", integration, "plugin.js"),
      to: join(pluginDir, "dist", integration, "plugin.js"),
      managed: true,
    },
    {
      from: join(sourceDir, "dist", integration, "activation.js"),
      to: join(pluginDir, "dist", integration, "activation.js"),
      managed: true,
    },
    {
      // The plugin resolves its packaged skill three levels above its own
      // directory, so SKILL.md must sit under the plugin directory root.
      from: join(sourceDir, ".opencode", "skills", SKILL_ID, "SKILL.md"),
      to: join(pluginDir, ".opencode", "skills", SKILL_ID, "SKILL.md"),
      managed: true,
    },
  ];
}

function plan(options: InstallOptions, sourceDir: string): InstallPlan {
  const files: SkillCopy[] = [
    { from: join(sourceDir, ".opencode", "skills", SKILL_ID, "SKILL.md"), to: join(skillDir(options), "SKILL.md") },
    { from: join(sourceDir, ".opencode", "skill", SKILL_ID, "USAGE.md"), to: join(skillDir(options), "USAGE.md") },
  ];
  const configs: PlannedConfig[] = [];
  if (options.host === "opencode") {
    const server = { type: "local", command: [options.execPath, options.cliPath, "mcp"] };
    const configPath = openCodeConfigPath(options);
    configs.push({
      path: configPath,
      backup: true,
      merge: (current) =>
        mergeOpenCodeConfig(current ?? "{}\n", SKILL_ID, server, { jsonc: configPath.endsWith(".jsonc") }),
    });
    if (!options.noPlugin) {
      files.push(...pluginCopies(options, sourceDir));
      configs.push({
        path: join(openCodePluginDir(options), "index.js"),
        backup: true,
        merge: (current) => {
          const content = pluginEntrySource();
          return { content, changed: current !== content };
        },
      });
    }
  } else if (options.host === "claude") {
    const server = { type: "stdio", command: options.execPath, args: [options.cliPath, "mcp"] };
    configs.push({
      // CLAUDE_CONFIG_DIR moves ~/.claude.json along with ~/.claude.
      path: options.scope === "global" ? join(claudeConfigRoot(options), ".claude.json") : join(options.cwd, ".mcp.json"),
      backup: true,
      merge: (current) => mergeClaudeConfig(current ?? "{}\n", SKILL_ID, server),
    });
    // Real command files (<config>/commands/<name>.md), generated from the catalog.
    for (const command of CLAUDE_SLASH_COMMANDS) {
      const content = renderClaudeCommand(command);
      configs.push({
        path: join(claudeCommandsDir(options), claudeCommandFileName(command.name)),
        backup: true,
        merge: (current) => mergeManagedCommand(current, content),
      });
    }
    // The hook is opt-in; without the flag settings.json is not touched.
    if (options.claudeHook) {
      const hookCommand = claudeHookCommand(options.execPath, options.cliPath);
      configs.push({
        path: join(hostRoot(options), "settings.json"),
        backup: true,
        merge: (current) => mergeClaudeSettings(current ?? "{}\n", hookCommand),
      });
    }
  } else if (options.host === "gemini") {
    // agy (the current Gemini agent CLI) reads stdio servers from
    // <gemini dir>/config/mcp_config.json - verified with `agy mcp list` -
    // and does not see settings.json's mcpServers. It also ignores
    // GEMINI_CLI_HOME, so its file is anchored at $HOME/.gemini (or
    // geminiConfigDir), never at the legacy CLI's home. The legacy
    // @google/gemini-cli still reads the top-level mcpServers object in
    // settings.json, so both files get the same entry. The tool FQN is
    // mcp_<server>_<tool>.
    const server = { command: options.execPath, args: [options.cliPath, "mcp"] };
    configs.push({
      path: join(
        options.scope === "global" ? agyConfigRoot(options) : join(options.cwd, ".gemini"),
        "config",
        "mcp_config.json"
      ),
      backup: true,
      merge: (current) => mergeGeminiConfig(current ?? "{}\n", SKILL_ID, server),
    });
    configs.push({
      path: join(hostRoot(options), "settings.json"),
      backup: true,
      merge: (current) => mergeGeminiConfig(current ?? "{}\n", SKILL_ID, server),
    });
  } else {
    configs.push({
      path: join(hostRoot(options), "config.toml"),
      backup: true,
      merge: (current) => mergeCodexToml(current ?? "", SKILL_ID, options.execPath, [options.cliPath, "mcp"]),
    });
  }
  const instructions = instructionsPath(options);
  const block = instructionsBlock(options.host, skillDir(options));
  configs.push({
    path: instructions,
    backup: true,
    merge: (current) => mergeManagedBlock(current ?? "", block, instructions, markersFor(options.host)),
  });
  return { files, configs };
}

// --- Execution --------------------------------------------------------------

async function planFileCopy(file: SkillCopy, force: boolean): Promise<InstallChange> {
  if (!existsSync(file.from)) {
    return { path: file.to, action: "skipped", detail: "source missing: " + file.from };
  }
  if (!existsSync(file.to)) return { path: file.to, action: "created" };
  const [source, existing] = await Promise.all([readFile(file.from, "utf8"), readFile(file.to, "utf8")]);
  if (existing === source) return { path: file.to, action: "unchanged" };
  if (!force && !file.managed) {
    return { path: file.to, action: "skipped", detail: "exists with different content; use --force to overwrite" };
  }
  return { path: file.to, action: "updated" };
}

async function applyFileCopy(file: SkillCopy, force: boolean): Promise<InstallChange> {
  const planned = await planFileCopy(file, force);
  if (planned.action === "created") {
    await mkdir(dirname(file.to), { recursive: true });
    await copyFile(file.from, file.to);
  } else if (planned.action === "updated") {
    // Replacing an existing file keeps its previous content as a backup.
    await copyFile(file.to, file.to + ".bak");
    await writeFile(file.to, await readFile(file.from, "utf8"), "utf8");
  }
  return planned;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const mode = existsSync(path) ? (await stat(path)).mode & 0o777 : 0o644;
  const temporary = path + ".tmp-" + process.pid;
  // Create privately, then apply the exact target mode before the rename.
  await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
  await chmod(temporary, mode);
  await rename(temporary, path);
}

function describeConfig(path: string, current: string | undefined, merged: MergeResult): InstallChange {
  if (merged.skipped) return { path, action: "skipped", detail: merged.skipped };
  if (!merged.changed) return { path, action: "unchanged" };
  return current === undefined
    ? { path, action: "created" }
    : { path, action: "updated", detail: "backup: " + path + ".bak" };
}

interface PlannedConfigState {
  config: PlannedConfig;
  current: string | undefined;
  merged: MergeResult;
}

export async function runInstall(
  options: InstallOptions,
  deps: { sourceDir?: string } = {}
): Promise<InstallReport> {
  const sourceDir = deps.sourceDir ?? (await resolveSkillSourceDir(options.cliPath));
  const installation = plan(options, sourceDir);

  // Pre-flight: plan every file copy and validate every config merge before
  // the first write. A malformed config or ambiguous instruction markers then
  // fail the install with the host untouched instead of a partial install.
  const plannedFiles: Array<{ file: SkillCopy; change: InstallChange }> = [];
  for (const file of installation.files) {
    plannedFiles.push({ file, change: await planFileCopy(file, options.force) });
  }
  const plannedConfigs: PlannedConfigState[] = [];
  for (const config of installation.configs) {
    const current = existsSync(config.path) ? await readFile(config.path, "utf8") : undefined;
    let merged: MergeResult;
    try {
      merged = config.merge(current);
    } catch (error) {
      throw new Error(
        "Cannot update " +
          config.path +
          " safely: " +
          (error instanceof Error ? error.message : String(error)) +
          ". Fix the file or remove it and re-run."
      );
    }
    plannedConfigs.push({ config, current, merged });
  }

  const changes: InstallChange[] = [];
  if (options.dryRun) {
    for (const planned of plannedFiles) changes.push(planned.change);
    for (const planned of plannedConfigs) {
      changes.push(describeConfig(planned.config.path, planned.current, planned.merged));
    }
    return { host: options.host, scope: options.scope, dryRun: true, changes };
  }

  for (const planned of plannedFiles) {
    changes.push(await applyFileCopy(planned.file, options.force));
  }
  for (const { config, current, merged } of plannedConfigs) {
    changes.push(describeConfig(config.path, current, merged));
    if (merged.skipped || !merged.changed) continue;
    if (current !== undefined && config.backup) await copyFile(config.path, config.path + ".bak");
    await writeAtomic(config.path, merged.content);
  }

  return { host: options.host, scope: options.scope, dryRun: false, changes };
}

/**
 * True when the CLI runs from a package-manager cache (npx/bunx) that may be
 * pruned. Registering that path would leave the host pointing at a deleted file.
 */
export function isTransientInstallPath(cliPath: string): boolean {
  const segments = resolve(cliPath).split(/[\\/]+/);
  return segments.includes("_npx") || segments.includes("_bunx");
}

export function defaultInstallOptions(parsed: ParsedInstallArgs, cliPath: string): InstallOptions {
  return {
    ...parsed,
    cwd: process.cwd(),
    home: homedir(),
    cliPath,
    execPath: process.execPath,
    codexHome: process.env["CODEX_HOME"],
    // An empty value is treated as unset, like other XDG consumers.
    xdgConfigHome: process.env["XDG_CONFIG_HOME"] || undefined,
    claudeConfigDir: process.env["CLAUDE_CONFIG_DIR"] || undefined,
    geminiCliHome: process.env["GEMINI_CLI_HOME"] || undefined,
  };
}
