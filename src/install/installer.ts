// Plug-and-play installation for host agents: copies the skill files and
// registers the MCP server in the host's own configuration format.

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const SKILL_ID = "nix-super-skill";

export type InstallHost = "opencode" | "claude" | "codex";
export type InstallScope = "global" | "project";

export interface InstallOptions {
  host: InstallHost;
  scope: InstallScope;
  dryRun: boolean;
  force: boolean;
  /** Directory that project-scope installs write into. */
  cwd: string;
  home: string;
  /** Absolute path to the running CLI entry point (dist/cli.js). */
  cliPath: string;
  /** Node executable used to launch the MCP server. */
  execPath: string;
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
}

export function parseInstallArgs(args: string[]): ParsedInstallArgs {
  const parsed: ParsedInstallArgs = { host: "opencode", scope: "global", dryRun: false, force: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--host") {
      const value = args[index + 1];
      if (value !== "opencode" && value !== "claude" && value !== "codex") {
        throw new Error("--host requires one of: opencode, claude, codex");
      }
      parsed.host = value;
      index += 1;
    } else if (arg === "--global") {
      parsed.scope = "global";
    } else if (arg === "--project") {
      parsed.scope = "project";
    } else if (arg === "--dry-run") {
      parsed.dryRun = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else {
      throw new Error("Unknown install option: " + arg);
    }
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

/** Scan JSON/JSONC, keeping source offsets for every node. */
export function scanJson(text: string): ScannedJson {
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
      skipTrivia();
      if (text[index] === "}") {
        index += 1;
        return { kind: "object", start, end: index, value: object, members };
      }
      for (;;) {
        skipTrivia();
        const keyOffset = index;
        const keyNode = parseValue();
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
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return { kind: "object", start, end: index, value: object, members };
        }
        throw new Error("Expected ',' or '}' at offset " + index);
      }
    }
    if (char === "[") {
      index += 1;
      const items: JsonNode[] = [];
      skipTrivia();
      if (text[index] === "]") {
        index += 1;
        return { kind: "array", start, end: index, value: [], items };
      }
      for (;;) {
        items.push(parseValue());
        skipTrivia();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return { kind: "array", start, end: index, value: items.map((item) => item.value), items };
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

export function parseJsonc<T = unknown>(text: string): T {
  return scanJson(text).value as T;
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
  const insertion = hasMembers
    ? ",\n" + innerIndent + entry
    : "\n" + innerIndent + entry + "\n" + objectIndent;
  return { text: text.slice(0, closing) + insertion + text.slice(closing), changed: true };
}

/**
 * Merge mcp.servers.<name> into an OpenCode config, preserving everything
 * else. Existing JSONC comments and formatting are kept because only the
 * relevant span is edited.
 */
export function mergeOpenCodeConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>
): { content: string; changed: boolean } {
  const scanned = scanJson(text);
  const unit = detectIndentUnit(text);
  const mcp = member(scanned.root, "mcp");
  const servers = member(mcp, "servers");
  const result = servers
    ? setObjectMember(text, servers, serverName, serverEntry, unit)
    : mcp
      ? setObjectMember(text, mcp, "servers", { [serverName]: serverEntry }, unit)
      : setObjectMember(text, scanned.root, "mcp", { servers: { [serverName]: serverEntry } }, unit);
  if (result.changed) verifyServerEntry(result.text, ["mcp", "servers", serverName], serverEntry);
  return { content: result.text, changed: result.changed };
}

/** Merge mcpServers.<name> into a Claude Code .mcp.json / ~/.claude.json. */
export function mergeClaudeConfig(
  text: string,
  serverName: string,
  serverEntry: Record<string, unknown>
): { content: string; changed: boolean } {
  const scanned = scanJson(text);
  const unit = detectIndentUnit(text);
  const servers = member(scanned.root, "mcpServers");
  const result = servers
    ? setObjectMember(text, servers, serverName, serverEntry, unit)
    : setObjectMember(text, scanned.root, "mcpServers", { [serverName]: serverEntry }, unit);
  if (result.changed) verifyServerEntry(result.text, ["mcpServers", serverName], serverEntry);
  return { content: result.text, changed: result.changed };
}

function verifyServerEntry(text: string, path: string[], expected: Record<string, unknown>): void {
  let node: unknown = parseJsonc(text);
  for (const key of path) {
    if (node === null || typeof node !== "object") throw new Error("MCP config merge verification failed: missing " + path.join("."));
    node = (node as Record<string, unknown>)[key];
  }
  if (JSON.stringify(node) !== JSON.stringify(expected)) {
    throw new Error("MCP config merge verification failed for " + path.join("."));
  }
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface TomlHeader {
  line: number;
  name: string;
  array: boolean;
}

/** Normalize a TOML table name, accepting single- and double-quoted segments. */
function normalizeTomlName(name: string): string {
  return name
    .replace(/["']/g, "")
    .split(".")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join(".");
}

function parseTomlHeader(line: string, lineNumber: number): TomlHeader | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith("[")) return undefined;
  const array = trimmed.startsWith("[[");
  const match = array
    ? /^\[\[([^\[\]]+)\]\]\s*(?:#.*)?$/.exec(trimmed)
    : /^\[([^\[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
  if (!match) throw new Error("invalid TOML table header on line " + lineNumber + ": " + trimmed);
  return { line: lineNumber, name: normalizeTomlName(match[1]!), array };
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
 * key/value pair, a comment or blank; tables may not repeat; values must be
 * balanced. This is not a full TOML parser, but it rejects the malformed or
 * conflicting files that would make a merge unsafe.
 */
function inspectCodexToml(text: string): TomlStructure {
  const headers: TomlHeader[] = [];
  const rootKeys: string[][] = [];
  const tables = new Set<string>();
  const arrays = new Set<string>();
  let current: string | undefined;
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
      current = header.name;
      if (header.array) {
        if (tables.has(header.name)) throw new Error("[[ " + header.name + " ]] on line " + lineNumber + " conflicts with a table of the same name");
        arrays.add(header.name);
      } else {
        if (tables.has(header.name)) throw new Error("duplicate TOML table [" + header.name + "] on line " + lineNumber);
        if (arrays.has(header.name)) throw new Error("[" + header.name + "] on line " + lineNumber + " conflicts with an array of tables");
        tables.add(header.name);
      }
      continue;
    }
    const keyMatch = /^("[^"]*"|'[^']*'|[A-Za-z0-9_-]+)(?:\.(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*\s*=\s*(.+)$/.exec(trimmed);
    if (!keyMatch) throw new Error("invalid TOML line " + lineNumber + ": " + trimmed);
    if (current === undefined) rootKeys.push(keyMatch[1]!.split("."));
    depth = scanTomlValue(keyMatch[2]!, 0);
    if (depth < 0) throw new Error("unbalanced TOML value on line " + lineNumber + ": " + trimmed);
  }
  if (depth > 0) throw new Error("unterminated TOML value at end of file");
  return { headers, rootKeys };
}

export function validateCodexToml(text: string): void {
  inspectCodexToml(text);
}

/** Lines of a table body (header excluded), keyed by the header's normalized name. */
function tableBody(lines: string[], headers: TomlHeader[], header: TomlHeader): string[] {
  const next = headers.find((candidate) => candidate.line > header.line);
  return lines.slice(header.line, next ? next.line - 1 : lines.length);
}

/**
 * Merge the [mcp_servers.<id>] table into a Codex config.toml, preserving all
 * other tables and comments. An existing table is found with or without a
 * trailing comment (and with quoted names) and rewritten in a normalized form,
 * so it is never duplicated. The merged result is validated before it is
 * returned; an unsafe file throws instead of being rewritten.
 */
export function mergeCodexToml(
  text: string,
  serverName: string,
  command: string,
  args: string[]
): { content: string; changed: boolean } {
  const structure = inspectCodexToml(text);
  const target = "mcp_servers." + serverName;
  for (const key of structure.rootKeys) {
    if (key[0] === "mcp_servers") {
      throw new Error(
        "mcp_servers is defined as a root-level key (" + key.join(".") + "); convert it to [mcp_servers.<name>] tables first"
      );
    }
  }
  const lines = text.split(/\r?\n/);
  const parent = structure.headers.find((header) => header.name === "mcp_servers" && !header.array);
  if (parent) {
    const keyPattern = new RegExp("^\\s*\"?" + escapeRegExp(serverName) + "\"?\\s*(?:\\.|=)");
    if (tableBody(lines, structure.headers, parent).some((line) => keyPattern.test(line))) {
      throw new Error(
        serverName + " is defined under [mcp_servers]; move it to its own [mcp_servers." + serverName + "] table first"
      );
    }
  }

  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const blockLines = [
    "[mcp_servers." + serverName + "]",
    "command = " + tomlString(command),
    "args = [" + args.map(tomlString).join(", ") + "]",
  ];
  const existing = structure.headers.find((header) => header.name === target && !header.array);
  if (!existing) {
    const prefix = text.length === 0 ? "" : text.endsWith("\n") ? eol : eol + eol;
    const content = text + prefix + blockLines.join(eol) + eol;
    validateCodexToml(content);
    return { content, changed: true };
  }

  const start = existing.line - 1;
  const section = tableBody(lines, structure.headers, existing);
  let lastContent = section.length - 1;
  while (lastContent >= 0 && section[lastContent]!.trim() === "") lastContent -= 1;
  const trailingBlank = section.slice(lastContent + 1);
  // Keep keys the installer does not manage (for example env) and comments.
  const extras = section
    .slice(0, lastContent + 1)
    .filter((line) => !/^\s*(command|args)\s*=/.test(line));
  const body = section.slice(0, lastContent + 1);
  const normalizedBody = [...blockLines.slice(1), ...extras];
  if (normalizedBody.join(eol) === body.join(eol)) {
    return { content: text, changed: false };
  }
  const content = [...lines.slice(0, start), ...blockLines, ...extras, ...trailingBlank, ...lines.slice(existing.line + section.length)].join(eol);
  validateCodexToml(content);
  const merged = inspectCodexToml(content).headers.filter((header) => header.name === target && !header.array);
  if (merged.length !== 1) {
    throw new Error("merged TOML would contain " + merged.length + " [mcp_servers." + serverName + "] tables");
  }
  return { content, changed: true };
}
// --- Planning ---------------------------------------------------------------

interface SkillCopy {
  from: string;
  to: string;
}

interface PlannedConfig {
  path: string;
  backup: boolean;
  merge: (current: string | undefined) => { content: string; changed: boolean };
}

interface InstallPlan {
  files: SkillCopy[];
  configs: PlannedConfig[];
}

function hostRoot(options: InstallOptions): string {
  if (options.host === "opencode") {
    return options.scope === "global" ? join(options.home, ".config", "opencode") : join(options.cwd, ".opencode");
  }
  if (options.host === "claude") {
    return options.scope === "global" ? join(options.home, ".claude") : join(options.cwd, ".claude");
  }
  return options.scope === "global" ? join(options.home, ".codex") : join(options.cwd, ".codex");
}

function skillDir(options: InstallOptions): string {
  return join(hostRoot(options), "skills", SKILL_ID);
}

function openCodeConfigPath(options: InstallOptions): string {
  const base = options.scope === "global" ? join(options.home, ".config", "opencode") : options.cwd;
  const jsonc = join(base, "opencode.jsonc");
  if (existsSync(jsonc) && !existsSync(join(base, "opencode.json"))) return jsonc;
  return join(base, "opencode.json");
}

const AGENTS_BEGIN = "<!-- nix-super-skill:begin -->";
const AGENTS_END = "<!-- nix-super-skill:end -->";

export function codexAgentsBlock(skillDirectory: string): string {
  return [
    AGENTS_BEGIN,
    "## Nix Super Skill",
    "",
    "For Nix work (flakes, devenv, NixOS, Home Manager), use the nix-super-skill MCP server",
    "tools (namespace nix). The skill instructions are at:",
    "",
    "- " + join(skillDirectory, "SKILL.md"),
    "- " + join(skillDirectory, "USAGE.md"),
    AGENTS_END,
  ].join("\n");
}

export function mergeManagedBlock(text: string, block: string): { content: string; changed: boolean } {
  const start = text.indexOf(AGENTS_BEGIN);
  const end = text.indexOf(AGENTS_END);
  if (start >= 0 && end > start) {
    const updated = text.slice(0, start) + block + text.slice(end + AGENTS_END.length);
    return { content: updated, changed: updated !== text };
  }
  const prefix = text.length === 0 ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  return { content: text + prefix + block + "\n", changed: true };
}

function plan(options: InstallOptions, sourceDir: string): InstallPlan {
  const files: SkillCopy[] = [
    { from: join(sourceDir, ".opencode", "skills", SKILL_ID, "SKILL.md"), to: join(skillDir(options), "SKILL.md") },
    { from: join(sourceDir, ".opencode", "skill", SKILL_ID, "USAGE.md"), to: join(skillDir(options), "USAGE.md") },
  ];
  const configs: PlannedConfig[] = [];
  if (options.host === "opencode") {
    const server = { type: "local", command: [options.execPath, options.cliPath, "mcp"] };
    configs.push({
      path: openCodeConfigPath(options),
      backup: true,
      merge: (current) => mergeOpenCodeConfig(current ?? "{}\n", SKILL_ID, server),
    });
  } else if (options.host === "claude") {
    const server = { type: "stdio", command: options.execPath, args: [options.cliPath, "mcp"] };
    configs.push({
      path: options.scope === "global" ? join(options.home, ".claude.json") : join(options.cwd, ".mcp.json"),
      backup: true,
      merge: (current) => mergeClaudeConfig(current ?? "{}\n", SKILL_ID, server),
    });
  } else {
    configs.push({
      path: join(hostRoot(options), "config.toml"),
      backup: true,
      merge: (current) => mergeCodexToml(current ?? "", SKILL_ID, options.execPath, [options.cliPath, "mcp"]),
    });
    const block = codexAgentsBlock(skillDir(options));
    configs.push({
      path: join(hostRoot(options), "AGENTS.md"),
      backup: true,
      merge: (current) => mergeManagedBlock(current ?? "", block),
    });
  }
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
  if (!force) return { path: file.to, action: "skipped", detail: "exists with different content; use --force to overwrite" };
  return { path: file.to, action: "updated" };
}

async function applyFileCopy(file: SkillCopy, force: boolean): Promise<InstallChange> {
  const planned = await planFileCopy(file, force);
  if (planned.action === "created") {
    await mkdir(dirname(file.to), { recursive: true });
    await copyFile(file.from, file.to);
  } else if (planned.action === "updated") {
    await writeFile(file.to, await readFile(file.from, "utf8"), "utf8");
  }
  return planned;
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + ".tmp-" + process.pid;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, path);
}

function describeConfig(path: string, current: string | undefined, changed: boolean): InstallChange {
  if (!changed) return { path, action: "unchanged" };
  return current === undefined
    ? { path, action: "created" }
    : { path, action: "updated", detail: "backup: " + path + ".bak" };
}

export async function runInstall(
  options: InstallOptions,
  deps: { sourceDir?: string } = {}
): Promise<InstallReport> {
  const sourceDir = deps.sourceDir ?? (await resolveSkillSourceDir(options.cliPath));
  const installation = plan(options, sourceDir);
  const changes: InstallChange[] = [];

  for (const file of installation.files) {
    changes.push(options.dryRun ? await planFileCopy(file, options.force) : await applyFileCopy(file, options.force));
  }

  for (const config of installation.configs) {
    const current = existsSync(config.path) ? await readFile(config.path, "utf8") : undefined;
    let merged: { content: string; changed: boolean };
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
    changes.push(describeConfig(config.path, current, merged.changed));
    if (options.dryRun || !merged.changed) continue;
    if (current !== undefined && config.backup) await copyFile(config.path, config.path + ".bak");
    await writeAtomic(config.path, merged.content);
  }

  return { host: options.host, scope: options.scope, dryRun: options.dryRun, changes };
}

export function defaultInstallOptions(parsed: ParsedInstallArgs, cliPath: string): InstallOptions {
  return {
    ...parsed,
    cwd: process.cwd(),
    home: homedir(),
    cliPath,
    execPath: process.execPath,
  };
}
