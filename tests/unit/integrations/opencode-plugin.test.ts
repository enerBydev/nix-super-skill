import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  NIX_PROTOCOL_TEXT,
  classifyToolInvocation,
  createSessionAttachState,
  detectNixIntent,
  parseSkillMarkdown,
} from "../../../src/integrations/opencode/activation.js";
import plugin, {
  DEFAULT_OPTIONS,
  PLUGIN_ID,
  createNixSuperSkillPlugin,
} from "../../../src/integrations/opencode/plugin.js";

const SKILL_ID = "nix-super-skill";

// Simulate a package without SKILL.md for the degradation tests without
// breaking the real reads used everywhere else.
const fsState = vi.hoisted(() => ({ skillMissing: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (fsState.skillMissing && String(args[0]).endsWith("SKILL.md")) {
        return actual.readFileSync("/nonexistent/SKILL.md", args[1] as never);
      }
      return actual.readFileSync(...args);
    },
  };
});

// ---------------------------------------------------------------------------
// Intent detection
// ---------------------------------------------------------------------------

describe("detectNixIntent", () => {
  const matches: Array<[string, string]> = [
    ["bare nix", "run nix build .#hello"],
    ["nix CLI flag", "what does nix --version print"],
    ["nixos", "my NixOS module fails to evaluate"],
    ["nixpkgs", "is this package in nixpkgs"],
    ["nix-shell", "open a nix-shell for this project"],
    ["nix-build", "nix-build ./default.nix"],
    ["home-manager", "configure home-manager for zsh"],
    ["devenv", "devenv up keeps crashing"],
    ["direnv", "why is direnv not loading"],
    ["flake.nix", "fix the inputs in flake.nix"],
    ["shell.nix", "convert shell.nix to a flake"],
    ["default.nix", "default.nix has a bad import"],
    ["upper case", "NIX DEVELOP"],
    ["punctuation", "nix, please evaluate this"],
  ];
  it.each(matches)("matches %s", (_label, text) => {
    const result = detectNixIntent(text);
    expect(result.match).toBe(true);
    expect(result.reasons.length).toBeGreaterThan(0);
  });

  const nonMatches: Array<[string, string]> = [
    ["phoenix", "start the phoenix server"],
    ["unix", "a unix socket permission error"],
    ["snowflake", "generate a snowflake id"],
    ["nix inside a word", "the nixpkgsx folder is weird"],
    ["nix suffix", "snix is not a thing"],
    ["nix prefix", "nixosx"],
    ["nix embedded", "denix"],
    ["plain conversation", "hello, how are you"],
    ["empty", ""],
    ["unrelated tool", "format this json with jq"],
  ];
  it.each(nonMatches)("does not match %s", (_label, text) => {
    expect(detectNixIntent(text)).toEqual({ match: false, reasons: [] });
  });

  it("matches on file signals only", () => {
    expect(detectNixIntent("look at this", ["flake.nix"]).match).toBe(true);
    expect(detectNixIntent("look at this", ["sub/dir/.envrc"]).match).toBe(true);
    expect(detectNixIntent("look at this", ["devenv.yaml"]).match).toBe(true);
    expect(detectNixIntent("look at this", ["flake.lock"]).match).toBe(true);
    expect(detectNixIntent("look at this", ["/nix/store/abc-hello/bin/hello"]).match).toBe(true);
  });

  it("does not match unrelated files", () => {
    expect(detectNixIntent("look at this", ["README.md", "src/index.ts"])).toEqual({ match: false, reasons: [] });
  });

  it("normalizes windows separators and reports each reason once", () => {
    const result = detectNixIntent("nix nix NIX", ["a\\b\\flake.nix", "c/flake.nix"]);
    expect(result.match).toBe(true);
    expect(result.reasons).toEqual(["text:nix", "file:.nix"]);
  });

  it("keeps the protocol text compact and tool-first", () => {
    const lines = NIX_PROTOCOL_TEXT.split("\n");
    expect(lines.length).toBeLessThanOrEqual(5);
    expect(NIX_PROTOCOL_TEXT).toContain("USAGE.md");
    expect(NIX_PROTOCOL_TEXT).toContain("nix-super-skill_nix_*");
    expect(NIX_PROTOCOL_TEXT.indexOf("call a Nix tool")).toBeLessThan(NIX_PROTOCOL_TEXT.lastIndexOf("nix CLI"));
  });
});

// ---------------------------------------------------------------------------
// Per-session bookkeeping
// ---------------------------------------------------------------------------

describe("createSessionAttachState", () => {
  it("attaches once per session by default", () => {
    const state = createSessionAttachState();
    expect(state.shouldAttach("a")).toBe(true);
    state.markAttached("a");
    expect(state.isAttached("a")).toBe(true);
    expect(state.shouldAttach("a")).toBe(false);
    expect(state.shouldAttach("b")).toBe(true);
  });

  it("resets a session after compaction", () => {
    const state = createSessionAttachState();
    state.markAttached("a");
    state.reset("a");
    expect(state.shouldAttach("a")).toBe(true);
  });

  it("can attach on every prompt when oncePerSession is false", () => {
    const state = createSessionAttachState({ oncePerSession: false });
    state.markAttached("a");
    expect(state.shouldAttach("a")).toBe(true);
  });

  it("bounds the tracked sessions", () => {
    const state = createSessionAttachState({ maxSessions: 2 });
    state.markAttached("a");
    state.markAttached("b");
    state.markAttached("c");
    expect(state.isAttached("a")).toBe(false);
    expect(state.isAttached("c")).toBe(true);
  });

  it("resets everything on request", () => {
    const state = createSessionAttachState();
    state.markAttached("a");
    state.markAttached("b");
    state.resetAll();
    expect(state.shouldAttach("a")).toBe(true);
    expect(state.shouldAttach("b")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Skill markdown parsing / invocation classification
// ---------------------------------------------------------------------------

describe("parseSkillMarkdown", () => {
  it("splits frontmatter metadata from the body", () => {
    const parsed = parseSkillMarkdown("---\nname: demo\ndescription: does things\n---\n# Body\n");
    expect(parsed.name).toBe("demo");
    expect(parsed.description).toBe("does things");
    expect(parsed.body).toBe("# Body\n");
  });

  it("handles markdown without frontmatter and quoted values", () => {
    expect(parseSkillMarkdown("# Just markdown").body).toBe("# Just markdown");
    expect(parseSkillMarkdown("---\nname: \"quoted\"\n---\nbody").name).toBe("quoted");
    expect(parseSkillMarkdown("---\ndescription: >-\n---\nbody").description).toBeUndefined();
  });
});

describe("classifyToolInvocation", () => {
  it("recognizes nix-super-skill tools", () => {
    expect(classifyToolInvocation("nix-super-skill_nix_eval")).toBe("nix-tool");
    expect(classifyToolInvocation("nix.eval")).toBe("nix-tool");
    expect(classifyToolInvocation("mcp_nix_flake_show")).toBe("nix-tool");
  });

  it("recognizes shell nix invocations", () => {
    expect(classifyToolInvocation("shell", { command: "nix build .#hello" })).toBe("shell-nix");
    expect(classifyToolInvocation("bash", { command: ["devenv", "up"] })).toBe("shell-nix");
    expect(classifyToolInvocation("shell", { command: "cd /tmp && nix-shell" })).toBe("shell-nix");
  });

  it("ignores everything else", () => {
    expect(classifyToolInvocation("shell", { command: "ls -la" })).toBe("other");
    expect(classifyToolInvocation("read", { path: "flake.nix" })).toBe("other");
    expect(classifyToolInvocation("", {})).toBe("other");
  });
});

// ---------------------------------------------------------------------------
// Plugin setup against a fake ctx mirroring the real host shapes
// ---------------------------------------------------------------------------

interface FakePromptEvent {
  sessionID: string;
  prompt: { text: string; files?: Array<{ path: string }>; skills?: Array<{ id: string }> };
}

/** The host context event is { session, agent, model, tools, system, messages }. */
interface FakeContextEvent {
  session?: string | { id: string };
  agent?: string;
  model?: string;
  tools?: string[];
  system?: string | string[];
  messages?: unknown[];
}

/** The host tool event is { tool, codemode, sessionID, agent, messageID, id, input }. */
interface FakeToolEvent {
  tool: string | { name: string };
  codemode?: boolean;
  sessionID?: string;
  agent?: string;
  messageID?: string;
  id?: string;
  input?: Record<string, unknown>;
}

/** The host storage is async: get returns a Promise. */
function createAsyncStorage() {
  const values = new Map<string, unknown>();
  return {
    values,
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  };
}

function createFakeContext(overrides: Record<string, unknown> = {}) {
  const skills = new Map<string, Record<string, unknown>>();
  const addedCommands: Array<Record<string, unknown>> = [];
  const promptHandlers: Array<(event: FakePromptEvent) => unknown> = [];
  const contextHandlers: Array<(event: FakeContextEvent) => unknown> = [];
  const compactionHandlers: Array<(event: unknown) => unknown> = [];
  const toolHandlers = new Map<string, (event: FakeToolEvent) => unknown>();
  const shellHandlers = new Map<string, (event: Record<string, unknown>) => unknown>();
  const sessionHooks: string[] = [];
  const storage = createAsyncStorage();
  let mcpServers: Record<string, unknown> = {};
  // The real host may run skill.transform callbacks after setup() returns;
  // queued callbacks run on flushSkillTransforms().
  const deferredSkillTransforms: Array<() => void> = [];
  const skillEditor = {
    get: (id: string) => skills.get(id),
    add: (entry: Record<string, unknown>) => skills.set(String(entry["id"]), entry),
    update: (id: string, updater: (entry: Record<string, unknown>) => Record<string, unknown>) => {
      const current = skills.get(id);
      if (current) skills.set(id, updater(current));
    },
    list: () => [...skills.keys()],
    remove: (id: string) => skills.delete(id),
  };

  const ctx = {
    skill: {
      transform: (fn: (editor: typeof skillEditor) => void) => deferredSkillTransforms.push(() => fn(skillEditor)),
    },
    session: {
      hook: (name: string, handler: any) => {
        sessionHooks.push(name);
        if (name === "prompt") promptHandlers.push(handler);
        if (name === "context") contextHandlers.push(handler);
        if (name === "compaction") compactionHandlers.push(handler);
      },
    },
    command: {
      transform: (fn: (editor: { add: (command: Record<string, unknown>) => void }) => void) => fn({ add: (command) => addedCommands.push(command) }),
    },
    tool: {
      hook: (name: string, handler: any) => toolHandlers.set(name, handler),
    },
    shell: {
      hook: (name: string, handler: any) => shellHandlers.set(name, handler),
    },
    storage,
    // The host MCP editor exposes list/get/set/update/remove: no add.
    mcp: {
      get: (name: string) => (mcpServers as any)[name],
      transform: (fn: (editor: Record<string, unknown>) => void) =>
        fn({
          list: () => Object.keys(mcpServers),
          get: (name: string) => mcpServers[name],
          set: (name: string, server: unknown) => {
            mcpServers = { ...mcpServers, [name]: server };
          },
          update: (name: string, updater: (server: unknown) => unknown) => {
            mcpServers = { ...mcpServers, [name]: updater(mcpServers[name]) };
          },
          remove: (name: string) => {
            const { [name]: _removed, ...rest } = mcpServers;
            mcpServers = rest;
          },
        }),
    },
    log: { debug: vi.fn(), warn: vi.fn() },
    ...overrides,
  };

  return {
    ctx,
    skills,
    addedCommands,
    promptHandlers,
    contextHandlers,
    compactionHandlers,
    toolHandlers,
    shellHandlers,
    sessionHooks,
    storage,
    getMcpServers: () => mcpServers,
    /** Run skill.transform callbacks now, as the host does after setup(). */
    flushSkillTransforms: () => {
      while (deferredSkillTransforms.length > 0) deferredSkillTransforms.shift()?.();
    },
  };
}

async function admit(handlers: Array<(event: FakePromptEvent) => unknown>, event: FakePromptEvent): Promise<FakePromptEvent> {
  for (const handler of handlers) await handler(event);
  return event;
}

describe("nix-super-skill activation plugin", () => {
  it("exports the V2 plugin shape with safe defaults", () => {
    expect(plugin.id).toBe(PLUGIN_ID);
    expect(typeof plugin.setup).toBe("function");
    expect(DEFAULT_OPTIONS).toEqual({
      autoAttach: true,
      attachOncePerSession: true,
      hideFromModelList: true,
      injectDirective: true,
      guardShell: "off",
      direnvEnv: false,
      registerMcp: false,
    });
  });

  it("registers the packaged skill as hidden but loadable by id", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();

    const skill = fake.skills.get(SKILL_ID);
    expect(skill).toBeDefined();
    expect(skill?.["autoinvoke"]).toBe(false);
    expect(String(skill?.["description"]).length).toBeGreaterThan(0);
    expect(String(skill?.["content"]).length).toBeGreaterThan(0);
    expect(String(skill?.["path"]).endsWith("SKILL.md")).toBe(true);
  });

  it("keeps an already discovered skill and only tunes autoinvoke", async () => {
    const fake = createFakeContext();
    fake.skills.set(SKILL_ID, { id: SKILL_ID, name: SKILL_ID, description: "existing", content: "body", autoinvoke: true });
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();
    expect(fake.skills.get(SKILL_ID)?.["description"]).toBe("existing");
  });

  it("attaches once per session for Nix prompts", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();

    const first = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build .#hello" } });
    expect(first.prompt.skills).toEqual([{ id: SKILL_ID }]);

    const second = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix flake check" } });
    expect(second.prompt.skills ?? []).toEqual([]);

    const other = await admit(fake.promptHandlers, { sessionID: "s2", prompt: { text: "devenv up" } });
    expect(other.prompt.skills).toEqual([{ id: SKILL_ID }]);
  });

  // Regression: the host dispatches "compaction", not "compacted".
  it("hooks compaction and re-attaches after it", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();

    expect(fake.sessionHooks).toContain("compaction");
    expect(fake.sessionHooks).not.toContain("compacted");
    expect(fake.compactionHandlers.length).toBe(1);

    await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
    for (const handler of fake.compactionHandlers) await handler({ sessionID: "s1" });
    const again = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
    expect(again.prompt.skills).toEqual([{ id: SKILL_ID }]);
  });

  it("does not attach for control prompts", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    for (const text of ["hello", "phoenix rising", "a unix socket", "snowflake id"]) {
      const event = await admit(fake.promptHandlers, { sessionID: "c", prompt: { text } });
      expect(event.prompt.skills ?? []).toEqual([]);
    }
  });

  it("does not duplicate a skill the prompt already carries", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();
    const event = await admit(fake.promptHandlers, {
      sessionID: "s1",
      prompt: { text: "nix build", skills: [{ id: SKILL_ID }] },
    });
    expect(event.prompt.skills).toEqual([{ id: SKILL_ID }]);
  });

  it("does nothing when autoAttach is disabled", async () => {
    const fake = createFakeContext();
    await createNixSuperSkillPlugin({ autoAttach: false }).setup(fake.ctx as any);
    const event = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
    expect(event.prompt.skills ?? []).toEqual([]);
  });

  // Regression for the skill-not-found risk: no SKILL.md means no id attach.
  it("does not attach when the packaged SKILL.md is missing", async () => {
    fsState.skillMissing = true;
    try {
      const fake = createFakeContext();
      await plugin.setup(fake.ctx as any);
      fake.flushSkillTransforms();
      expect(fake.skills.get(SKILL_ID)).toBeUndefined();
      const event = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
      expect(event.prompt.skills ?? []).toEqual([]);
    } finally {
      fsState.skillMissing = false;
    }
  });

  it("does not attach when the host has no skill domain", async () => {
    const fake = createFakeContext({ skill: undefined });
    await plugin.setup(fake.ctx as any);
    const event = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
    expect(event.prompt.skills ?? []).toEqual([]);
  });

  // Regression: the host runs skill.transform callbacks AFTER setup() returns.
  it("attaches once the deferred skill.transform callback has run", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);

    // Before the host applies the transform, the skill is not registered.
    expect(fake.skills.get(SKILL_ID)).toBeUndefined();
    const early = await admit(fake.promptHandlers, { sessionID: "early", prompt: { text: "nix build" } });
    expect(early.prompt.skills ?? []).toEqual([]);

    // The host applies it later; the same session (and new ones) attach now.
    fake.flushSkillTransforms();
    expect(fake.skills.get(SKILL_ID)).toBeDefined();
    const late = await admit(fake.promptHandlers, { sessionID: "late", prompt: { text: "nix build" } });
    expect(late.prompt.skills).toEqual([{ id: SKILL_ID }]);
    const retry = await admit(fake.promptHandlers, { sessionID: "early", prompt: { text: "nix build" } });
    expect(retry.prompt.skills).toEqual([{ id: SKILL_ID }]);
  });

  it("still does not attach after the deferred callback when SKILL.md is missing", async () => {
    fsState.skillMissing = true;
    try {
      const fake = createFakeContext();
      await plugin.setup(fake.ctx as any);
      fake.flushSkillTransforms();
      expect(fake.skills.get(SKILL_ID)).toBeUndefined();
      const event = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });
      expect(event.prompt.skills ?? []).toEqual([]);
    } finally {
      fsState.skillMissing = false;
    }
  });

  it("does not attach on a control prompt even after the deferred callback", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();
    const event = await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "hello there" } });
    expect(event.prompt.skills ?? []).toEqual([]);
  });

  // Regression: the host context event keys the session as `session`.
  it("injects the directive into context for attached sessions", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();

    await admit(fake.promptHandlers, { sessionID: "s1", prompt: { text: "nix build" } });

    const attached: FakeContextEvent = { session: "s1", agent: "build", model: "m", tools: [], system: ["base"], messages: [] };
    for (const handler of fake.contextHandlers) await handler(attached);
    expect(attached.system).toEqual(["base", NIX_PROTOCOL_TEXT]);

    const objectSession: FakeContextEvent = { session: { id: "s1" }, system: ["base"] };
    for (const handler of fake.contextHandlers) await handler(objectSession);
    expect(objectSession.system).toEqual(["base", NIX_PROTOCOL_TEXT]);

    const stringSystem: FakeContextEvent = { session: "s1", system: "base" };
    for (const handler of fake.contextHandlers) await handler(stringSystem);
    expect(String(stringSystem.system)).toContain(NIX_PROTOCOL_TEXT);
  });

  it("does not inject the directive for unattached or unknown sessions", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    fake.flushSkillTransforms();

    const unattached: FakeContextEvent = { session: "s1", system: ["base"] };
    for (const handler of fake.contextHandlers) await handler(unattached);
    expect(unattached.system).toEqual(["base"]);

    // No session key at all: never guess "default".
    await admit(fake.promptHandlers, { sessionID: "default", prompt: { text: "nix build" } });
    const unknown: FakeContextEvent = { system: ["base"] };
    for (const handler of fake.contextHandlers) await handler(unknown);
    expect(unknown.system).toEqual(["base"]);
  });

  it("registers the nix command", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    const command = fake.addedCommands.find((entry) => entry["name"] === "nix");
    expect(command).toBeDefined();
    expect(String(command?.["template"])).toContain(NIX_PROTOCOL_TEXT);
    expect(String(command?.["template"])).toContain("$ARGUMENTS");
  });

  // Regression: the host sends tool arguments as `input` and storage is async.
  it("counts nix tool and shell invocations without mutating commands", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);

    const before = fake.toolHandlers.get("execute.before");
    expect(before).toBeDefined();
    const input = { command: "nix build .#hello" };
    await before?.({ tool: "shell", codemode: false, sessionID: "s1", agent: "build", messageID: "m1", id: "call1", input });
    expect(input.command).toBe("nix build .#hello");
    await before?.({ tool: "nix-super-skill_nix_eval", sessionID: "s1", input: { expression: "1 + 1" } });
    await before?.({ tool: "shell", sessionID: "s1", input: { command: "nix flake check" } });
    await fake.toolHandlers.get("execute.after")?.({ tool: "read", sessionID: "s1", input: { path: "x" } });

    expect(await fake.storage.get("nix-super-skill.counts.shell-nix")).toBe(2);
    expect(await fake.storage.get("nix-super-skill.counts.nix-tool")).toBe(1);
  });

  it("does not warn about shell nix calls in the default guard mode", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    await fake.toolHandlers.get("execute.before")?.({ tool: "shell", input: { command: "nix build" } });
    expect(fake.ctx.log.warn).not.toHaveBeenCalled();
  });

  it("warns about shell nix calls in guard warn mode", async () => {
    const fake = createFakeContext();
    await createNixSuperSkillPlugin({ guardShell: "warn" }).setup(fake.ctx as any);
    await fake.toolHandlers.get("execute.before")?.({ tool: "shell", input: { command: "nix build" } });
    expect(fake.ctx.log.warn).toHaveBeenCalledTimes(1);
  });

  it("leaves shell creation alone unless direnvEnv is enabled", async () => {
    const fake = createFakeContext();
    await plugin.setup(fake.ctx as any);
    expect(fake.shellHandlers.has("create.before")).toBe(false);

    const optIn = createFakeContext();
    await createNixSuperSkillPlugin({ direnvEnv: true }).setup(optIn.ctx as any);
    const event = { command: "echo hi", env: { EXISTING: "1" } };
    await optIn.shellHandlers.get("create.before")?.(event);
    expect(event.env.EXISTING).toBe("1");
  });

  // Regression: the host MCP editor has set/update, not add.
  it("registers MCP through the real editor only when enabled", async () => {
    const off = createFakeContext();
    await plugin.setup(off.ctx as any);
    expect(off.getMcpServers()[SKILL_ID]).toBeUndefined();

    const on = createFakeContext();
    await createNixSuperSkillPlugin({ registerMcp: true }).setup(on.ctx as any);
    const server = on.getMcpServers()[SKILL_ID] as { command: string[] };
    expect(server.command[0]).toBe("node");
  });

  it("does not overwrite an MCP server the host already has", async () => {
    const set = vi.fn();
    const update = vi.fn();
    const fake = createFakeContext({
      mcp: { get: () => ({ command: ["custom"] }), transform: (fn: any) => fn({ get: () => ({ command: ["custom"] }), set, update, list: () => [] }) },
    });
    await createNixSuperSkillPlugin({ registerMcp: true }).setup(fake.ctx as any);
    expect(set).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("handles an async MCP get without registering a present server", async () => {
    const set = vi.fn();
    const fake = createFakeContext({
      mcp: { get: async () => undefined, transform: (fn: any) => fn({ get: async () => ({ command: ["custom"] }), set, update: vi.fn(), list: () => [] }) },
    });
    await createNixSuperSkillPlugin({ registerMcp: true }).setup(fake.ctx as any);
    await Promise.resolve();
    await Promise.resolve();
    expect(set).not.toHaveBeenCalled();
  });

  it("does not throw when every domain is missing", async () => {
    await expect(plugin.setup({} as any)).resolves.toBeUndefined();
    await expect(plugin.setup(undefined as any)).resolves.toBeUndefined();
  });

  it("does not throw when every domain throws", async () => {
    const explode = () => {
      throw new Error("host exploded");
    };
    const ctx = {
      skill: { transform: explode },
      session: { hook: explode },
      command: { transform: explode },
      tool: { hook: explode },
      shell: { hook: explode },
      storage: { get: explode, set: explode },
      mcp: { get: explode, transform: explode },
      log: { debug: vi.fn(), warn: vi.fn() },
    };
    await expect(plugin.setup(ctx as any)).resolves.toBeUndefined();
  });

  it("never references process.execPath in the plugin source", () => {
    const source = readFileSync(fileURLToPath(new URL("../../../src/integrations/opencode/plugin.ts", import.meta.url)), "utf8");
    expect(source).not.toContain("process.execPath");
    expect(source).not.toMatch(/\bexecPath\b/);
  });

  it("never imports @opencode-ai/plugin at runtime", () => {
    const source = readFileSync(fileURLToPath(new URL("../../../src/integrations/opencode/plugin.ts", import.meta.url)), "utf8");
    expect(source).not.toMatch(/^import .*@opencode-ai\/plugin/m);
    expect(source).not.toMatch(/^import .*@opencode\/plugin/m);
  });
});
