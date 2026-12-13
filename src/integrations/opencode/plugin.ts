// OpenCode V2 activation plugin for nix-super-skill.
//
// A V2 plugin is a package exporting `{ id, setup(ctx) }`. setup is lazy (it
// runs at the first prompt admission), so everything here is cheap and every
// optional domain is feature-detected. Plugin errors are silent and a thrown
// setup can break the host, so no code path in this file is allowed to throw.
//
// @opencode-ai/plugin is a peer dependency for host-provided types only: this
// module must never import it at runtime, or loading the plugin would depend
// on the host package being resolvable from the plugin's own location.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  NIX_PROTOCOL_TEXT,
  classifyToolInvocation,
  createSessionAttachState,
  detectNixIntent,
  parseSkillMarkdown,
} from "./activation.js";

export interface NixSuperSkillPluginOptions {
  /** Attach the skill automatically when a prompt looks like Nix work. */
  autoAttach: boolean;
  /** Attach at most once per session (reset on compaction). */
  attachOncePerSession: boolean;
  /** Hide the skill from the model's skill list; it stays loadable by id. */
  hideFromModelList: boolean;
  /** Inject the compact Nix directive when the skill was attached. */
  injectDirective: boolean;
  /** Shell accounting: "off" does nothing, "warn" logs nix CLI preference. */
  guardShell: "off" | "warn";
  /** Merge direnv environment into shell commands (opt-in). */
  direnvEnv: boolean;
  /** Register the MCP server from the plugin when it is absent (opt-in). */
  registerMcp: boolean;
}

export const DEFAULT_OPTIONS: NixSuperSkillPluginOptions = {
  autoAttach: true,
  attachOncePerSession: true,
  hideFromModelList: true,
  injectDirective: true,
  guardShell: "off",
  direnvEnv: false,
  registerMcp: false,
};

export const PLUGIN_ID = "nix-super-skill";
const SKILL_ID = PLUGIN_ID;

// ---------------------------------------------------------------------------
// Minimal structural host types (type-only view of the OpenCode V2 ctx).
// ---------------------------------------------------------------------------

interface SkillEntry {
  id: string;
  name: string;
  description: string;
  path?: string;
  content: string;
  autoinvoke?: boolean;
}

interface SkillEditor {
  get(id: string): SkillEntry | undefined;
  add(entry: SkillEntry): void;
}

interface SkillTransform {
  transform(fn: (editor: SkillEditor) => void): void;
}

interface PromptEvent {
  sessionID?: string;
  prompt?: { text?: string; files?: unknown[]; skills?: unknown[] };
}

// The host context event is { session, agent, model, tools, system, messages }:
// the session key lives on `session`, not on a top-level sessionID.
interface ContextEvent {
  session?: unknown;
  sessionID?: string;
  system?: string[] | string;
}

interface SessionHooks {
  hook(name: "prompt", handler: (event: PromptEvent) => void | Promise<void>): void;
  hook(name: "context", handler: (event: ContextEvent) => void | Promise<void>): void;
  hook(name: "compaction", handler: (event: unknown) => void | Promise<void>): void;
  hook(name: string, handler: (event: any) => void | Promise<void>): void;
}

// The host tool event is { tool, codemode, sessionID, agent, messageID, id, input }.
interface ToolEvent {
  sessionID?: string;
  tool?: { name?: string } | string;
  input?: Record<string, unknown>;
  args?: Record<string, unknown>;
  result?: unknown;
  output?: unknown;
  error?: unknown;
}

interface ToolHooks {
  hook(name: "execute.before" | "execute.after", handler: (event: ToolEvent) => void | Promise<void>): void;
  hook(name: string, handler: (event: ToolEvent) => void | Promise<void>): void;
}

interface CommandEditor {
  add(command: { name: string; description?: string; template: string }): void;
}

interface CommandTransform {
  transform(fn: (editor: CommandEditor) => void): void;
}

interface McpServerEntry {
  type?: string;
  command?: string[];
  enabled?: boolean;
  [key: string]: unknown;
}

// The host MCP editor exposes list, get, set, update and remove (no add).
interface McpEditor {
  list?(): unknown;
  get?(name: string): McpServerEntry | undefined | Promise<McpServerEntry | undefined>;
  set?(name: string, server: McpServerEntry): void;
  update?(name: string, updater: (server: McpServerEntry | undefined) => McpServerEntry): void;
  remove?(name: string): void;
}

interface McpDomain {
  get(name: string): McpServerEntry | undefined | Promise<McpServerEntry | undefined>;
  transform?(fn: (editor: McpEditor) => void): void;
}

interface ShellCreateEvent {
  command?: string | string[];
  env?: Record<string, string>;
}

interface ShellHooks {
  hook(name: "create.before", handler: (event: ShellCreateEvent) => void | Promise<void>): void;
  hook(name: string, handler: (event: ShellCreateEvent) => void | Promise<void>): void;
}

// The host storage is async: get returns a Promise.
interface StorageDomain {
  get(key: string): unknown | Promise<unknown>;
  set(key: string, value: unknown): void | Promise<void>;
}

interface PluginLogger {
  debug(message: string, extra?: unknown): void;
  warn(message: string, extra?: unknown): void;
}

export interface PluginContext {
  skill?: SkillTransform;
  mcp?: McpDomain;
  tool?: ToolHooks;
  session?: SessionHooks;
  command?: CommandTransform;
  shell?: ShellHooks;
  storage?: StorageDomain;
  event?: unknown;
  log?: PluginLogger;
  options?: Partial<NixSuperSkillPluginOptions>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Plain object check that does not add an index signature to typed values. */
function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

/** Run a step in isolation: plugin errors are silent, so never let one escape. */
function attempt<T>(log: PluginLogger | undefined, label: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (error) {
    try {
      log?.debug(`[${PLUGIN_ID}] ${label} skipped: ${error instanceof Error ? error.message : String(error)}`);
    } catch {
      // Logging must never be the reason the host breaks.
    }
    return undefined;
  }
}

/** Resolve a packaged asset next to the compiled plugin (dist/integrations/opencode). */
function resolvePackagedAsset(relativePath: string): string | undefined {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    // Compiled layout: dist/integrations/opencode/plugin.js -> package root is 3 up.
    // Source layout (vitest): src/integrations/opencode/plugin.ts -> 3 up as well.
    const candidate = resolve(here, "..", "..", "..", relativePath);
    readFileSync(candidate);
    return candidate;
  } catch {
    return undefined;
  }
}

function loadPackagedSkill(): SkillEntry | undefined {
  const path = resolvePackagedAsset(join(".opencode", "skills", SKILL_ID, "SKILL.md"));
  if (!path) return undefined;
  try {
    const markdown = readFileSync(path, "utf8");
    const parsed = parseSkillMarkdown(markdown);
    return {
      id: SKILL_ID,
      name: parsed.name ?? SKILL_ID,
      description: parsed.description ?? "Nix tooling, knowledge and safety guidance.",
      path,
      content: parsed.body,
      autoinvoke: true,
    };
  } catch {
    return undefined;
  }
}

function skillAttached(event: { prompt?: { skills?: unknown[] } }): boolean {
  const skills = event.prompt?.skills;
  if (!Array.isArray(skills)) return false;
  return skills.some((entry) => (typeof entry === "string" ? entry : isRecord(entry) ? entry["id"] : undefined) === SKILL_ID);
}

function promptText(event: PromptEvent): string {
  const text = event.prompt?.text;
  return typeof text === "string" ? text : "";
}

function promptFiles(event: PromptEvent): string[] {
  const files = event.prompt?.files;
  if (!Array.isArray(files)) return [];
  return files
    .map((file) => (typeof file === "string" ? file : isRecord(file) ? (file["path"] ?? file["filename"] ?? file["name"]) : undefined))
    .filter((file): file is string => typeof file === "string");
}

function toolName(event: ToolEvent): string {
  const tool = event.tool;
  if (typeof tool === "string") return tool;
  return typeof tool?.name === "string" ? tool.name : "";
}

// The host sends tool arguments as `input`; `args` is accepted as a fallback.
function toolArgs(event: ToolEvent): Record<string, unknown> {
  if (isRecord(event.input)) return event.input;
  return isRecord(event.args) ? event.args : {};
}

/**
 * Resolve the session id from a host event. Prompt events carry sessionID;
 * context events carry { session, ... } where session is an id or an object.
 */
function sessionKey(event: { session?: unknown; sessionID?: string }): string | undefined {
  const session = event.session;
  if (typeof session === "string") return session;
  if (isRecord(session)) {
    const id = session["id"] ?? session["sessionID"];
    if (typeof id === "string") return id;
  }
  return typeof event.sessionID === "string" ? event.sessionID : undefined;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return isRecord(value) && typeof value["then"] === "function";
}

function normalizeOptions(input: unknown): NixSuperSkillPluginOptions {
  const merged: NixSuperSkillPluginOptions = { ...DEFAULT_OPTIONS };
  if (!isRecord(input)) return merged;
  if (typeof input["autoAttach"] === "boolean") merged.autoAttach = input["autoAttach"];
  if (typeof input["attachOncePerSession"] === "boolean") merged.attachOncePerSession = input["attachOncePerSession"];
  if (typeof input["hideFromModelList"] === "boolean") merged.hideFromModelList = input["hideFromModelList"];
  if (typeof input["injectDirective"] === "boolean") merged.injectDirective = input["injectDirective"];
  if (input["guardShell"] === "warn" || input["guardShell"] === "off") merged.guardShell = input["guardShell"];
  if (typeof input["direnvEnv"] === "boolean") merged.direnvEnv = input["direnvEnv"];
  if (typeof input["registerMcp"] === "boolean") merged.registerMcp = input["registerMcp"];
  return merged;
}

// ---------------------------------------------------------------------------
// Setup steps
// ---------------------------------------------------------------------------

/** The skill is hidden from the model list when both flags allow it. */
function hidden(options: NixSuperSkillPluginOptions): boolean {
  return options.autoAttach && options.hideFromModelList;
}

/**
 * Whether the host can resolve the skill. The host may run the
 * skill.transform callback after setup() returns, so this is a mutable ref
 * updated inside the callback and read by the prompt hook at call time -
 * never a value captured when setup() finishes.
 */
interface SkillAvailability {
  available: boolean;
}

/**
 * Register the packaged skill (when the host does not already know it) and
 * record whether it is available. The prompt hook only attaches the id when
 * this is true, so a missing SKILL.md degrades to no attachment instead of a
 * prompt that fails with skill-not-found.
 */
function registerSkill(
  ctx: PluginContext,
  options: NixSuperSkillPluginOptions,
  log: PluginLogger | undefined,
  loadSkill: () => SkillEntry | undefined,
  availability: SkillAvailability,
): void {
  const skill = ctx.skill;
  if (!skill || typeof skill.transform !== "function") return;
  skill.transform((editor) => {
    try {
      if (!editor || typeof editor.get !== "function") return;
      let existing: SkillEntry | undefined;
      try {
        existing = editor.get(SKILL_ID);
      } catch {
        existing = undefined;
      }
      if (existing) {
        availability.available = true;
        // Already discovered from .opencode/skills: only tune autoinvoke.
        if (hidden(options) && existing.autoinvoke !== false) {
          const update = (editor as SkillEditor & { update?: (id: string, fn: (skill: SkillEntry) => SkillEntry) => void }).update;
          if (typeof update === "function") update.call(editor, SKILL_ID, (skill) => ({ ...skill, autoinvoke: false }));
        }
        return;
      }
      const packaged = loadSkill();
      if (!packaged) {
        log?.debug(`[${PLUGIN_ID}] packaged SKILL.md not found; skill not registered`);
        return;
      }
      // autoinvoke=false keeps it out of the model's skill list (no double
      // advertisement next to the MCP tools) while it stays loadable by id.
      editor.add({ ...packaged, autoinvoke: !hidden(options) });
      availability.available = true;
    } catch {
      // Never throw from the host's transform callback.
    }
  });
}

function registerSessionHooks(
  ctx: PluginContext,
  options: NixSuperSkillPluginOptions,
  sessions: ReturnType<typeof createSessionAttachState>,
  log: PluginLogger | undefined,
  skillAvailable: () => boolean,
): void {
  const session = ctx.session;
  if (!session || typeof session.hook !== "function") return;

  attempt(log, "session.hook(prompt)", () => session.hook("prompt", (event) => {
    try {
      if (!options.autoAttach || !isObject(event)) return;
      const key = sessionKey(event) ?? "default";
      if (!sessions.shouldAttach(key)) return;
      const intent = detectNixIntent(promptText(event), promptFiles(event));
      if (!intent.match) return;
      if (!isObject(event.prompt)) event.prompt = {};
      const skills = Array.isArray(event.prompt.skills) ? event.prompt.skills : [];
      if (skillAttached(event)) {
        sessions.markAttached(key);
        return;
      }
      // Only attach a skill the host can actually resolve: attaching an
      // unregistered id would fail the whole prompt with skill-not-found.
      if (!skillAvailable()) return;
      // Deterministic attach: the host expands the id into the skill body
      // without a model call.
      event.prompt.skills = [...skills, { id: SKILL_ID }];
      sessions.markAttached(key);
      log?.debug(`[${PLUGIN_ID}] attached for ${key}: ${intent.reasons.join(", ")}`);
    } catch {
      // Never throw from a hook.
    }
  }));

  attempt(log, "session.hook(context)", () => session.hook("context", (event) => {
    try {
      if (!options.injectDirective || !isObject(event)) return;
      const key = sessionKey(event);
      // Without a session key the event cannot be tied to an attach, so do
      // not inject: a directive for the wrong session is worse than none.
      if (!key || !sessions.isAttached(key)) return;
      if (typeof event.system === "string") {
        event.system = `${event.system}\n\n${NIX_PROTOCOL_TEXT}`;
      } else if (Array.isArray(event.system)) {
        event.system.push(NIX_PROTOCOL_TEXT);
      } else {
        event.system = [NIX_PROTOCOL_TEXT];
      }
    } catch {
      // Never throw from a hook.
    }
  }));

  // Compaction rebuilds the context; forget the session so the skill can be
  // attached again. The host dispatches "compaction" (not "compacted").
  attempt(log, "session.hook(compaction)", () => {
    session.hook("compaction", (event: unknown) => {
      try {
        const key = isObject(event) ? sessionKey(event as { session?: unknown; sessionID?: string }) : undefined;
        if (key) sessions.reset(key);
        else sessions.resetAll();
      } catch {
        // Never throw from a hook.
      }
    });
  });
}

function registerCommand(ctx: PluginContext, log: PluginLogger | undefined): void {
  const command = ctx.command;
  if (!command || typeof command.transform !== "function") return;
  command.transform((editor) => {
    if (!editor || typeof editor.add !== "function") return;
    editor.add({
      name: "nix",
      description: "Nix task: attaches nix-super-skill and states the tool-first protocol",
      template: `${NIX_PROTOCOL_TEXT}\n\nTask: $ARGUMENTS`,
    });
  });
  log?.debug(`[${PLUGIN_ID}] registered the nix command`);
}

function registerToolAccounting(
  ctx: PluginContext,
  options: NixSuperSkillPluginOptions,
  log: PluginLogger | undefined,
): void {
  const tool = ctx.tool;
  if (!tool || typeof tool.hook !== "function") return;
  const storage = ctx.storage;
  // Host storage is async and has no atomic increment: serialize read-modify-
  // write so parallel tool calls cannot lose a count.
  let pending: Promise<void> = Promise.resolve();

  const record = async (phase: "before" | "after", event: ToolEvent): Promise<void> => {
    try {
      if (!isObject(event)) return;
      const kind = classifyToolInvocation(toolName(event), toolArgs(event));
      if (kind === "other") return;
      if (storage && typeof storage.get === "function" && typeof storage.set === "function") {
        const key = `${PLUGIN_ID}.counts.${kind}`;
        pending = pending.then(async () => {
          try {
            // storage.get returns a Promise on the host.
            const current = await storage.get(key);
            await storage.set(key, (typeof current === "number" ? current : 0) + 1);
          } catch {
            // Counting is best effort.
          }
        });
        await pending;
      }
      if (options.guardShell === "warn" && phase === "before" && kind === "shell-nix") {
        log?.warn(`[${PLUGIN_ID}] shell nix invocation: prefer a nix-super-skill_nix_* tool when one fits`);
      }
    } catch {
      // Never throw from a hook.
    }
  };

  attempt(log, "tool.hook(execute.before)", () => tool.hook("execute.before", (event) => record("before", event)));
  attempt(log, "tool.hook(execute.after)", () => tool.hook("execute.after", (event) => record("after", event)));
}

function registerShellHook(
  ctx: PluginContext,
  options: NixSuperSkillPluginOptions,
  log: PluginLogger | undefined,
): void {
  const shell = ctx.shell;
  if (!shell || typeof shell.hook !== "function" || !options.direnvEnv) return;
  attempt(log, "shell.hook(create.before)", () => shell.hook("create.before", (event) => {
    try {
      if (!isObject(event) || (event.env && typeof event.env["DIRENV_DIFF"] === "string")) return;
      // Opt-in: merge only what direnv exported into this process. Never
      // evaluates .envrc here, and never overwrites an explicit value.
      const env: Record<string, string> = event.env ? { ...event.env } : {};
      for (const [key, value] of Object.entries(process.env)) {
        if (typeof value !== "string") continue;
        if (!key.startsWith("DIRENV_") && key !== "IN_NIX_SHELL" && key !== "NIX_PATH") continue;
        if (!(key in env)) env[key] = value;
      }
      event.env = env;
    } catch {
      // Never throw from a hook.
    }
  }));
  log?.debug(`[${PLUGIN_ID}] direnv environment merge enabled`);
}

function registerMcp(
  ctx: PluginContext,
  options: NixSuperSkillPluginOptions,
  log: PluginLogger | undefined,
): void {
  if (!options.registerMcp) return;
  const mcp = ctx.mcp;
  if (!mcp || typeof mcp.transform !== "function") return;

  mcp.transform((editor) => {
    if (!isObject(editor)) return;
    const server: McpServerEntry = {
      type: "local",
      // Never spawn the host binary: inside a plugin the process executable
      // is the OpenCode Bun runtime, not Node, so resolve node from PATH.
      command: ["node", resolvePackagedAsset(join("dist", "cli.js")) ?? "nix-super-skill", "mcp"],
      enabled: true,
    };
    // The host editor exposes list/get/set/update/remove (no add). Only add
    // the server when it is absent, and never overwrite a user's entry.
    const setIfAbsent = (existing: unknown): void => {
      try {
        if (existing !== undefined) return;
        if (typeof editor.set === "function") editor.set(PLUGIN_ID, server);
        else if (typeof editor.update === "function") editor.update(PLUGIN_ID, () => server);
      } catch {
        // Registration is best effort.
      }
    };
    let existing: unknown;
    try {
      existing = typeof editor.get === "function" ? editor.get(PLUGIN_ID) : undefined;
    } catch {
      return;
    }
    if (isThenable(existing)) {
      Promise.resolve(existing).then(setIfAbsent).catch(() => {});
      return;
    }
    if (typeof editor.get !== "function") {
      setIfAbsent(undefined);
      return;
    }
    setIfAbsent(existing);
  });
  log?.debug(`[${PLUGIN_ID}] MCP registration requested`);
}

// ---------------------------------------------------------------------------
// Plugin entry
// ---------------------------------------------------------------------------

export function createNixSuperSkillPlugin(options: Partial<NixSuperSkillPluginOptions> = {}) {
  const configured = normalizeOptions(options);
  return {
    id: PLUGIN_ID,
    async setup(ctx: PluginContext): Promise<void> {
      try {
        if (!isObject(ctx)) return;
        const log = ctx.log;
        const merged = normalizeOptions({ ...configured, ...(ctx.options ?? {}) });
        const sessions = createSessionAttachState({ oncePerSession: merged.attachOncePerSession });

        // Load SKILL.md once: registering and attaching must agree on it.
        let packagedSkill: SkillEntry | undefined;
        const loadSkill = (): SkillEntry | undefined => {
          packagedSkill ??= loadPackagedSkill();
          return packagedSkill;
        };
        const skillAvailability: SkillAvailability = { available: false };
        attempt(log, "skill.transform", () => registerSkill(ctx, merged, log, loadSkill, skillAvailability));

        // The hook reads the ref at call time: the transform callback may
        // only run after setup() has returned.
        attempt(log, "session hooks", () => registerSessionHooks(ctx, merged, sessions, log, () => skillAvailability.available));
        attempt(log, "command.transform", () => registerCommand(ctx, log));
        attempt(log, "tool hooks", () => registerToolAccounting(ctx, merged, log));
        attempt(log, "shell hook", () => registerShellHook(ctx, merged, log));
        attempt(log, "mcp", () => registerMcp(ctx, merged, log));
      } catch {
        // Never throw from setup.
      }
    },
  };
}

const plugin = createNixSuperSkillPlugin();
export default plugin;
