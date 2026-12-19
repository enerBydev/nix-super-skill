import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InstallOptions,
  defaultInstallOptions,
  claudeHookCommand,
  isTransientInstallPath,
  markersFor,
  mergeClaudeConfig,
  mergeClaudeSettings,
  mergeCodexToml,
  mergeGeminiConfig,
  mergeManagedBlock,
  mergeManagedCommand,
  mergeOpenCodeConfig,
  parseInstallArgs,
  parseJsonc,
  runInstall,
  toolFirstDirective,
  shellQuote,
} from "../../../src/install/installer.js";
import {
  CLAUDE_COMMAND_MARKER,
  CLAUDE_SLASH_COMMANDS,
  claudeCommandFileName,
} from "../../../src/integrations/claudecode/slash-commands.js";

let tempDir: string;
let sourceDir: string;
let home: string;
let project: string;

const SKILL_MD = "---\nname: nix-super-skill\ndescription: test skill\n---\n\n# Skill\n";
const USAGE_MD = "# Agent Usage Contract\n\nTest usage.\n";
const PLUGIN_JS = "export default { id: \"nix-super-skill\", async setup() {} };\n";
const ACTIVATION_JS = "export const detectNixIntent = () => ({ match: false, reasons: [] });\n";

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "installer-test-"));
  sourceDir = join(tempDir, "package");
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  await mkdir(join(sourceDir, ".opencode", "skills", "nix-super-skill"), { recursive: true });
  await mkdir(join(sourceDir, ".opencode", "skill", "nix-super-skill"), { recursive: true });
  await writeFile(join(sourceDir, ".opencode", "skills", "nix-super-skill", "SKILL.md"), SKILL_MD);
  await writeFile(join(sourceDir, ".opencode", "skill", "nix-super-skill", "USAGE.md"), USAGE_MD);
  await mkdir(join(sourceDir, "dist", "integrations", "opencode"), { recursive: true });
  await writeFile(join(sourceDir, "dist", "integrations", "opencode", "plugin.js"), PLUGIN_JS);
  await writeFile(join(sourceDir, "dist", "integrations", "opencode", "activation.js"), ACTIVATION_JS);
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function options(overrides: Partial<InstallOptions> = {}): InstallOptions {
  return {
    host: "opencode",
    scope: "global",
    dryRun: false,
    force: false,
    cwd: project,
    home,
    cliPath: join(tempDir, "package", "dist", "cli.js"),
    execPath: "/usr/bin/node",
    ...overrides,
  };
}

async function install(overrides: Partial<InstallOptions> = {}) {
  return runInstall(options(overrides), { sourceDir });
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
}

async function snapshotTree(root: string): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const entries: string[] = [];
  async function walk(dir: string, prefix: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, prefix + entry.name + "/");
      else entries.push(prefix + entry.name);
    }
  }
  await walk(root, "");
  return entries.sort();
}

describe("parseInstallArgs", () => {
  it("defaults to opencode, global, no dry run", () => {
    expect(parseInstallArgs([])).toEqual({
      host: "opencode",
      scope: "global",
      dryRun: false,
      force: false,
      noPlugin: false,
      claudeHook: false,
    });
  });

  it("parses every supported flag", () => {
    expect(
      parseInstallArgs(["--host", "claude", "--project", "--dry-run", "--force", "--no-plugin", "--claude-hook"])
    ).toEqual({
      host: "claude",
      scope: "project",
      dryRun: true,
      force: true,
      noPlugin: true,
      claudeHook: true,
    });
  });

  it("accepts every documented host", () => {
    for (const host of ["opencode", "claude", "codex", "gemini"] as const) {
      expect(parseInstallArgs(["--host", host]).host).toBe(host);
    }
  });

  it("rejects unknown hosts and options", () => {
    expect(() => parseInstallArgs(["--host", "vim"])).toThrow("--host requires one of");
    expect(() => parseInstallArgs(["--wat"])).toThrow("Unknown install option: --wat");
  });

  it("accepts --claude-hook only for the Claude host", () => {
    expect(() => parseInstallArgs(["--claude-hook"])).toThrow("--claude-hook requires --host claude");
    expect(() => parseInstallArgs(["--host", "codex", "--claude-hook"])).toThrow("--claude-hook requires --host claude");
    expect(parseInstallArgs(["--host", "claude", "--claude-hook"]).claudeHook).toBe(true);
  });
});

describe("OpenCode install", () => {
  it("copies skill files and registers the MCP server globally", async () => {
    const report = await install();
    const skills = join(home, ".config", "opencode", "skills", "nix-super-skill");
    expect(await readFile(join(skills, "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(await readFile(join(skills, "USAGE.md"), "utf8")).toBe(USAGE_MD);

    const config = await readJson(join(home, ".config", "opencode", "opencode.json"));
    expect(config["mcp"]).toEqual({
      servers: {
        "nix-super-skill": {
          type: "local",
          command: ["/usr/bin/node", join(tempDir, "package", "dist", "cli.js"), "mcp"],
        },
      },
    });
    expect(report.changes.every((change) => change.action === "created")).toBe(true);
    expect(report.dryRun).toBe(false);
  });

  it("is idempotent and reports unchanged files", async () => {
    await install();
    const configPath = join(home, ".config", "opencode", "opencode.json");
    const first = await readFile(configPath, "utf8");
    const pluginDir = join(home, ".config", "opencode", "plugins", "nix-super-skill");
    const pluginTree = await snapshotTree(pluginDir);
    const second = await install();
    expect(await readFile(configPath, "utf8")).toBe(first);
    expect(await snapshotTree(pluginDir)).toEqual(pluginTree);
    expect(second.changes.every((change) => change.action === "unchanged")).toBe(true);
    expect(second.changes.filter((change) => change.path.startsWith(pluginDir))).toHaveLength(4);
  });

  it("installs the activation plugin where OpenCode scans it", async () => {
    const report = await install();
    const pluginDir = join(home, ".config", "opencode", "plugins", "nix-super-skill");
    // OpenCode V2 discovers immediate plugin directories under plugins/ and
    // loads their root index module; the entry re-exports the packaged plugin.
    expect(await readFile(join(pluginDir, "index.js"), "utf8")).toContain(
      'export { default } from "./dist/integrations/opencode/plugin.js";'
    );
    expect(await readFile(join(pluginDir, "dist", "integrations", "opencode", "plugin.js"), "utf8")).toBe(PLUGIN_JS);
    expect(await readFile(join(pluginDir, "dist", "integrations", "opencode", "activation.js"), "utf8")).toBe(ACTIVATION_JS);
    // The plugin resolves its packaged SKILL.md three levels above itself.
    expect(await readFile(join(pluginDir, ".opencode", "skills", "nix-super-skill", "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(report.changes.find((change) => change.path === join(pluginDir, "index.js"))?.action).toBe("created");
  });

  it("refreshes a stale managed plugin copy without --force and keeps a backup", async () => {
    await install();
    const pluginPath = join(
      home,
      ".config",
      "opencode",
      "plugins",
      "nix-super-skill",
      "dist",
      "integrations",
      "opencode",
      "plugin.js"
    );
    await writeFile(pluginPath, "stale");
    const report = await install();
    expect(report.changes.find((change) => change.path === pluginPath)?.action).toBe("updated");
    expect(await readFile(pluginPath + ".bak", "utf8")).toBe("stale");
    expect(await readFile(pluginPath, "utf8")).toBe(PLUGIN_JS);
  });

  it("preserves other plugins and plugin entries in the config", async () => {
    const pluginsDir = join(home, ".config", "opencode", "plugins");
    await mkdir(join(pluginsDir, "other-plugin"), { recursive: true });
    await writeFile(join(pluginsDir, "other-plugin", "index.js"), "export default {};\n");
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(configPath, '{ "plugins": ["./plugins/other-plugin"] }\n');

    await install();

    expect(await readFile(join(pluginsDir, "other-plugin", "index.js"), "utf8")).toBe("export default {};\n");
    const config = await readJson(configPath);
    expect(config["plugins"]).toEqual(["./plugins/other-plugin"]);
  });

  it("skips plugin registration with --no-plugin but still registers MCP", async () => {
    const report = await install({ noPlugin: true });
    expect(existsSync(join(home, ".config", "opencode", "plugins"))).toBe(false);
    expect(report.changes.some((change) => change.path.includes(join(".config", "opencode", "plugins")))).toBe(false);
    const config = await readJson(join(home, ".config", "opencode", "opencode.json"));
    expect((config["mcp"] as any).servers["nix-super-skill"].type).toBe("local");
  });

  it("preserves unrelated settings and backs up the config", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    const original = JSON.stringify({ theme: "dark", mcp: { servers: { other: { type: "remote", url: "https://x" } } } }, null, 2);
    await writeFile(configPath, original);

    await install();

    const config = await readJson(configPath);
    expect(config["theme"]).toBe("dark");
    expect((config["mcp"] as any).servers.other).toEqual({ type: "remote", url: "https://x" });
    expect((config["mcp"] as any).servers["nix-super-skill"].type).toBe("local");
    expect(await readFile(configPath + ".bak", "utf8")).toBe(original);
  });

  it("preserves JSONC comments when updating opencode.jsonc", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.jsonc");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    const original = [
      "{",
      "  // keep the theme",
      '  "theme": "dark",',
      '  "mcp": {',
      '    // existing servers stay',
      '    "servers": {',
      '      "other": { "type": "remote", "url": "https://x" }',
      "    }",
      "  }",
      "}",
      "",
    ].join("\n");
    await writeFile(configPath, original);

    await install();

    const updated = await readFile(configPath, "utf8");
    expect(updated).toContain("// keep the theme");
    expect(updated).toContain("// existing servers stay");
    const parsed = parseJsonc<any>(updated);
    expect(parsed.theme).toBe("dark");
    expect(parsed.mcp.servers.other).toEqual({ type: "remote", url: "https://x" });
    expect(parsed.mcp.servers["nix-super-skill"].type).toBe("local");
  });

  it("fails with a clear message instead of corrupting invalid config", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    const broken = '{ "theme": "dark", }';
    await writeFile(configPath, broken);
    await expect(install()).rejects.toThrow(/Cannot update .*opencode\.json safely/);
    expect(await readFile(configPath, "utf8")).toBe(broken);
  });

  it("honors XDG_CONFIG_HOME for global installs", async () => {
    const xdg = join(tempDir, "xdg-config");
    await install({ xdgConfigHome: xdg });
    const root = join(xdg, "opencode");
    expect(existsSync(join(root, "opencode.json"))).toBe(true);
    expect(existsSync(join(root, "plugins", "nix-super-skill", "index.js"))).toBe(true);
    expect(existsSync(join(root, "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(root, "AGENTS.md"))).toBe(true);
    // Nothing was written to the default HOME/.config location.
    expect(existsSync(join(home, ".config"))).toBe(false);
  });

  it("writes into the project directory with --project", async () => {
    await install({ scope: "project" });
    expect(existsSync(join(project, ".opencode", "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    const config = await readJson(join(project, "opencode.json"));
    expect((config["mcp"] as any).servers["nix-super-skill"].type).toBe("local");
    expect(existsSync(join(home, ".config"))).toBe(false);
  });

  it("does not overwrite a modified skill file without --force", async () => {
    await install();
    const skillPath = join(home, ".config", "opencode", "skills", "nix-super-skill", "SKILL.md");
    await writeFile(skillPath, "customized");
    const skipped = await install();
    expect(skipped.changes.find((change) => change.path === skillPath)?.action).toBe("skipped");
    expect(await readFile(skillPath, "utf8")).toBe("customized");

    const forced = await install({ force: true });
    expect(forced.changes.find((change) => change.path === skillPath)?.action).toBe("updated");
    expect(await readFile(skillPath, "utf8")).toBe(SKILL_MD);
  });
});

describe("dry run", () => {
  it("writes nothing", async () => {
    const report = await install({ dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(await snapshotTree(home)).toEqual([]);
    expect(existsSync(join(project, ".opencode"))).toBe(false);
    expect(report.changes.some((change) => change.action === "created")).toBe(true);
  });
});

describe("write confinement", () => {
  it("only writes inside the host config and skill directories", async () => {
    await install();
    const configRoot = join(home, ".config", "opencode");
    expect(await snapshotTree(home)).toEqual([
      ".config/opencode/AGENTS.md",
      ".config/opencode/opencode.json",
      ".config/opencode/plugins/nix-super-skill/.opencode/skills/nix-super-skill/SKILL.md",
      ".config/opencode/plugins/nix-super-skill/dist/integrations/opencode/activation.js",
      ".config/opencode/plugins/nix-super-skill/dist/integrations/opencode/plugin.js",
      ".config/opencode/plugins/nix-super-skill/index.js",
      ".config/opencode/skills/nix-super-skill/SKILL.md",
      ".config/opencode/skills/nix-super-skill/USAGE.md",
    ]);
    expect(existsSync(configRoot)).toBe(true);
    expect(await snapshotTree(project)).toEqual([]);
  });

  it("keeps the project install inside the project directory", async () => {
    await install({ scope: "project" });
    expect(await snapshotTree(project)).toEqual([
      ".opencode/plugins/nix-super-skill/.opencode/skills/nix-super-skill/SKILL.md",
      ".opencode/plugins/nix-super-skill/dist/integrations/opencode/activation.js",
      ".opencode/plugins/nix-super-skill/dist/integrations/opencode/plugin.js",
      ".opencode/plugins/nix-super-skill/index.js",
      ".opencode/skills/nix-super-skill/SKILL.md",
      ".opencode/skills/nix-super-skill/USAGE.md",
      "AGENTS.md",
      "opencode.json",
    ]);
    expect(existsSync(join(home, ".config"))).toBe(false);
  });
});

describe("Claude and Codex installs", () => {
  it("writes Claude .mcp.json and skill files for a project install", async () => {
    await install({ host: "claude", scope: "project" });
    const config = await readJson(join(project, ".mcp.json"));
    expect((config["mcpServers"] as any)["nix-super-skill"]).toEqual({
      type: "stdio",
      command: "/usr/bin/node",
      args: [join(tempDir, "package", "dist", "cli.js"), "mcp"],
    });
    expect(existsSync(join(project, ".claude", "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
  });

  it("leaves a malformed Codex config byte-identical", async () => {
    const configPath = join(home, ".codex", "config.toml");
    await mkdir(join(home, ".codex"), { recursive: true });
    const broken = "[mcp_servers.other\ncommand = \"x\"\n";
    await writeFile(configPath, broken);
    await expect(install({ host: "codex" })).rejects.toThrow(/Cannot update .*config\.toml safely/);
    expect(await readFile(configPath, "utf8")).toBe(broken);
    expect(existsSync(configPath + ".bak")).toBe(false);
  });

  it("updates a commented Codex table without duplicating it", async () => {
    const configPath = join(home, ".codex", "config.toml");
    await mkdir(join(home, ".codex"), { recursive: true });
    await writeFile(configPath, '[mcp_servers.nix-super-skill] # mine\ncommand = "old"\n');
    await install({ host: "codex" });
    const toml = await readFile(configPath, "utf8");
    expect(toml.match(/\[mcp_servers\.nix-super-skill\]/g)).toHaveLength(1);
    expect(toml).toContain('command = "/usr/bin/node"');
    expect(await readFile(configPath + ".bak", "utf8")).toBe('[mcp_servers.nix-super-skill] # mine\ncommand = "old"\n');
  });
  it("honors CLAUDE_CONFIG_DIR for global installs", async () => {
    const claudeDir = join(tempDir, "claude-config");
    await install({ host: "claude", claudeConfigDir: claudeDir, claudeHook: true });
    expect(existsSync(join(claudeDir, ".claude.json"))).toBe(true);
    expect(existsSync(join(claudeDir, "CLAUDE.md"))).toBe(true);
    expect(existsSync(join(claudeDir, "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(claudeDir, "commands", "nix-eval.md"))).toBe(true);
    expect(existsSync(join(claudeDir, "settings.json"))).toBe(true);
    expect(existsSync(join(home, ".claude"))).toBe(false);
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
  });

  it("writes Codex config.toml and AGENTS.md", async () => {
    await install({ host: "codex" });
    const codexHome = join(home, ".codex");
    const toml = await readFile(join(codexHome, "config.toml"), "utf8");
    expect(toml).toContain("[mcp_servers.nix-super-skill]");
    expect(toml).toContain('command = "/usr/bin/node"');
    expect(toml).toContain(JSON.stringify(join(tempDir, "package", "dist", "cli.js")));
    const agents = await readFile(join(codexHome, "AGENTS.md"), "utf8");
    expect(agents).toContain("<!-- nix-super-skill:begin -->");
    expect(agents).toContain(join(codexHome, "skills", "nix-super-skill", "SKILL.md"));

    const second = await install({ host: "codex" });
    expect(second.changes.every((change) => change.action === "unchanged")).toBe(true);
    expect(await readFile(join(codexHome, "config.toml"), "utf8")).toBe(toml);
  });
});

describe("Gemini install", () => {
  const skillFiles = (root: string) => join(root, "skills", "nix-super-skill");
  const expectedServer = () => ({
    command: "/usr/bin/node",
    args: [join(tempDir, "package", "dist", "cli.js"), "mcp"],
  });

  it("copies skill files, mcp_config.json, settings.json and GEMINI.md globally", async () => {
    const report = await install({ host: "gemini" });
    const geminiDir = join(home, ".gemini");
    expect(await readFile(join(skillFiles(geminiDir), "SKILL.md"), "utf8")).toBe(SKILL_MD);
    expect(await readFile(join(skillFiles(geminiDir), "USAGE.md"), "utf8")).toBe(USAGE_MD);

    // agy reads MCP servers here; the entry is exactly command+args (no disabled).
    const mcpConfig = await readJson(join(geminiDir, "config", "mcp_config.json"));
    expect(mcpConfig["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });

    // The legacy @google/gemini-cli reads settings.json.
    const settings = await readJson(join(geminiDir, "settings.json"));
    expect(settings["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });

    const geminiMd = await readFile(join(geminiDir, "GEMINI.md"), "utf8");
    expect(geminiMd).toContain("<!-- nix-super-skill:begin:gemini -->");
    expect(geminiMd).toContain("<!-- nix-super-skill:end:gemini -->");
    expect(geminiMd).toContain("mcp_nix-super-skill_nix.eval");
    expect(geminiMd).toContain(join(skillFiles(geminiDir), "SKILL.md"));
    expect(report.changes.every((change) => change.action === "created")).toBe(true);
  });

  it("writes the project .gemini tree and GEMINI.md at the project root", async () => {
    await install({ host: "gemini", scope: "project" });
    const geminiDir = join(project, ".gemini");
    expect(existsSync(join(skillFiles(geminiDir), "SKILL.md"))).toBe(true);
    expect(existsSync(join(skillFiles(geminiDir), "USAGE.md"))).toBe(true);
    const mcpConfig = await readJson(join(geminiDir, "config", "mcp_config.json"));
    expect(mcpConfig["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });
    const settings = await readJson(join(geminiDir, "settings.json"));
    expect(settings["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });
    expect(existsSync(join(project, "GEMINI.md"))).toBe(true);
    expect(existsSync(join(geminiDir, "GEMINI.md"))).toBe(false);
    expect(existsSync(join(home, ".gemini"))).toBe(false);
  });

  it("registers in config/mcp_config.json where agy reads it, preserving other servers and their fields", async () => {
    const configPath = join(home, ".gemini", "config", "mcp_config.json");
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    const original =
      JSON.stringify(
        { mcpServers: { other: { command: "x", args: ["y"], disabled: true, env: { K: "v" } } } },
        null,
        2
      ) + "\n";
    await writeFile(configPath, original);

    const first = await install({ host: "gemini" });
    expect(first.changes.find((change) => change.path === configPath)?.action).toBe("updated");
    const config = await readJson(configPath);
    expect((config["mcpServers"] as any).other).toEqual({ command: "x", args: ["y"], disabled: true, env: { K: "v" } });
    expect((config["mcpServers"] as any)["nix-super-skill"]).toEqual(expectedServer());
    expect(await readFile(configPath + ".bak", "utf8")).toBe(original);
    const merged = await readFile(configPath, "utf8");

    const second = await install({ host: "gemini" });
    expect(second.changes.find((change) => change.path === configPath)?.action).toBe("unchanged");
    expect(await readFile(configPath, "utf8")).toBe(merged);
  });

  it("rejects a JSONC mcp_config.json untouched, before writing anything", async () => {
    const configPath = join(home, ".gemini", "config", "mcp_config.json");
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    const jsonc = '{\n  // agy rejects comments too\n  "mcpServers": {},\n}\n';
    await writeFile(configPath, jsonc);

    await expect(install({ host: "gemini" })).rejects.toThrow(/Cannot update .*mcp_config\.json safely/);

    expect(await readFile(configPath, "utf8")).toBe(jsonc);
    expect(existsSync(configPath + ".bak")).toBe(false);
    expect(existsSync(join(home, ".gemini", "settings.json"))).toBe(false);
    expect(existsSync(join(home, ".gemini", "skills"))).toBe(false);
    expect(existsSync(join(home, ".gemini", "GEMINI.md"))).toBe(false);
  });

  it("preserves unrelated settings and mcpServers entries, backs up, and is idempotent", async () => {
    const settingsPath = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"), { recursive: true });
    const original =
      JSON.stringify({ theme: "dark", mcpServers: { other: { command: "x", args: ["y"], env: { K: "v" } } } }, null, 2) + "\n";
    await writeFile(settingsPath, original);

    const first = await install({ host: "gemini" });
    expect(first.changes.find((change) => change.path === settingsPath)?.action).toBe("updated");
    const settings = await readJson(settingsPath);
    expect(settings["theme"]).toBe("dark");
    expect((settings["mcpServers"] as any).other).toEqual({ command: "x", args: ["y"], env: { K: "v" } });
    expect((settings["mcpServers"] as any)["nix-super-skill"]).toEqual(expectedServer());
    expect(await readFile(settingsPath + ".bak", "utf8")).toBe(original);
    const merged = await readFile(settingsPath, "utf8");

    const second = await install({ host: "gemini" });
    expect(second.changes.every((change) => change.action === "unchanged")).toBe(true);
    expect(await readFile(settingsPath, "utf8")).toBe(merged);
  });

  it("rejects a comments-only settings.json untouched, with no backup or partial install", async () => {
    const settingsPath = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"), { recursive: true });
    const commentsOnly = '{ // comment\n "theme": "dark"\n }\n';
    await writeFile(settingsPath, commentsOnly);

    await expect(install({ host: "gemini" })).rejects.toThrow(/Gemini JSON configuration must be strict JSON/);

    expect(await readFile(settingsPath, "utf8")).toBe(commentsOnly);
    expect(existsSync(settingsPath + ".bak")).toBe(false);
    expect(existsSync(join(home, ".gemini", "skills"))).toBe(false);
    expect(existsSync(join(home, ".gemini", "GEMINI.md"))).toBe(false);
  });

  it("keeps the separator next to the last value when inserting", async () => {
    const settingsPath = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"), { recursive: true });
    await writeFile(settingsPath, '{\n  "theme": "dark"\n  }\n');

    await install({ host: "gemini" });

    const content = await readFile(settingsPath, "utf8");
    expect(content).not.toMatch(/\n\s*,/);
    expect(() => JSON.parse(content)).not.toThrow();
  });

  it("requires strict JSON: a JSONC settings.json is rejected untouched", async () => {
    const settingsPath = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"), { recursive: true });
    const jsonc = '{\n  // gemini settings are strict JSON\n  "theme": "dark",\n}\n';
    await writeFile(settingsPath, jsonc);
    await expect(install({ host: "gemini" })).rejects.toThrow(/Cannot update .*settings\.json safely/);
    expect(await readFile(settingsPath, "utf8")).toBe(jsonc);
    expect(existsSync(settingsPath + ".bak")).toBe(false);
    expect(existsSync(join(home, ".gemini", "skills"))).toBe(false);
  });

  it("honors geminiConfigDir and backs up an existing GEMINI.md", async () => {
    const geminiDir = join(tempDir, "gemini-config");
    await mkdir(geminiDir, { recursive: true });
    const instructions = join(geminiDir, "GEMINI.md");
    await writeFile(instructions, "# My rules\n");

    await install({ host: "gemini", geminiConfigDir: geminiDir });

    expect(existsSync(join(geminiDir, "config", "mcp_config.json"))).toBe(true);
    expect(existsSync(join(geminiDir, "settings.json"))).toBe(true);
    expect(existsSync(join(skillFiles(geminiDir), "SKILL.md"))).toBe(true);
    expect(await readFile(instructions + ".bak", "utf8")).toBe("# My rules\n");
    const updated = await readFile(instructions, "utf8");
    expect(updated).toContain("# My rules");
    expect(updated).toContain("<!-- nix-super-skill:begin:gemini -->");
    expect(existsSync(join(home, ".gemini"))).toBe(false);
  });

  it("uses Gemini-specific markers that leave AGENTS.md and CLAUDE.md blocks alone", async () => {
    await install({ host: "codex", scope: "project" });
    await install({ host: "claude", scope: "project" });
    await install({ host: "gemini", scope: "project" });

    const geminiMd = await readFile(join(project, "GEMINI.md"), "utf8");
    expect(geminiMd).toContain("<!-- nix-super-skill:begin:gemini -->");
    expect(geminiMd).not.toContain("<!-- nix-super-skill:begin -->");
    expect(geminiMd).not.toContain(":claude -->");

    const agents = await readFile(join(project, "AGENTS.md"), "utf8");
    expect(agents).toContain("<!-- nix-super-skill:begin -->");
    expect(agents).not.toContain(":gemini");

    const claudeMd = await readFile(join(project, "CLAUDE.md"), "utf8");
    expect(claudeMd).toContain("<!-- nix-super-skill:begin:claude -->");
    expect(claudeMd).not.toContain(":gemini");
  });

  it("keeps agy's MCP config under $HOME while GEMINI_CLI_HOME redirects the legacy CLI", async () => {
    const geminiHome = join(tempDir, "gemini-home");
    await install({ host: "gemini", geminiCliHome: geminiHome });

    // agy ignores GEMINI_CLI_HOME (observed with `agy mcp list`), so its file
    // must stay where agy actually reads it.
    const agyConfig = await readJson(join(home, ".gemini", "config", "mcp_config.json"));
    expect(agyConfig["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });
    expect(existsSync(join(home, ".gemini", "settings.json"))).toBe(false);
    expect(existsSync(join(geminiHome, ".gemini", "config", "mcp_config.json"))).toBe(false);

    // The legacy gemini-cli honors GEMINI_CLI_HOME.
    const legacyDir = join(geminiHome, ".gemini");
    const settings = await readJson(join(legacyDir, "settings.json"));
    expect(settings["mcpServers"]).toEqual({ "nix-super-skill": expectedServer() });
    expect(existsSync(join(skillFiles(legacyDir), "SKILL.md"))).toBe(true);
    expect(existsSync(join(legacyDir, "GEMINI.md"))).toBe(true);
  });

  it("puts both Gemini MCP configs under $HOME without GEMINI_CLI_HOME or geminiConfigDir", async () => {
    await install({ host: "gemini" });
    const geminiDir = join(home, ".gemini");
    expect(await readJson(join(geminiDir, "config", "mcp_config.json"))).toEqual({
      mcpServers: { "nix-super-skill": expectedServer() },
    });
    expect(await readJson(join(geminiDir, "settings.json"))).toEqual({
      mcpServers: { "nix-super-skill": expectedServer() },
    });
  });

  it("lets geminiConfigDir win over GEMINI_CLI_HOME", async () => {
    const geminiHome = join(tempDir, "gemini-home");
    const explicit = join(tempDir, "explicit-gemini");
    await install({ host: "gemini", geminiCliHome: geminiHome, geminiConfigDir: explicit });
    expect(await readJson(join(explicit, "config", "mcp_config.json"))).toEqual({
      mcpServers: { "nix-super-skill": expectedServer() },
    });
    expect(await readJson(join(explicit, "settings.json"))).toEqual({
      mcpServers: { "nix-super-skill": expectedServer() },
    });
    expect(existsSync(join(explicit, "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(geminiHome, ".gemini"))).toBe(false);
  });

  it("ignores GEMINI_CLI_HOME for project installs", async () => {
    const geminiHome = join(tempDir, "gemini-home");
    await install({ host: "gemini", scope: "project", geminiCliHome: geminiHome });
    expect(existsSync(join(project, ".gemini", "config", "mcp_config.json"))).toBe(true);
    expect(existsSync(join(project, ".gemini", "settings.json"))).toBe(true);
    expect(existsSync(join(geminiHome))).toBe(false);
  });

  it("writes nothing on --dry-run", async () => {
    const report = await install({ host: "gemini", dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(existsSync(join(home, ".gemini"))).toBe(false);
    expect(existsSync(join(project, ".gemini"))).toBe(false);
    expect(existsSync(join(project, "GEMINI.md"))).toBe(false);
    expect(report.changes.some((change) => change.action === "created")).toBe(true);
  });

  it("names Gemini's fully qualified MCP tool spelling", () => {
    const directive = toolFirstDirective("gemini");
    expect(directive).toContain("mcp_nix-super-skill_nix.eval");
    expect(directive).toContain("mcp_nix-super-skill_nix.*");
    // Other hosts keep their own spelling.
    expect(toolFirstDirective("codex")).toContain("nix.* (for example nix.eval)");
    expect(toolFirstDirective("opencode")).toContain("nix-super-skill_nix_eval");
    expect(toolFirstDirective("claude")).toContain("mcp__nix-super-skill__nix_eval");
  });

  it("gives every host a distinct marker pair", () => {
    expect(markersFor("gemini")).toEqual({
      begin: "<!-- nix-super-skill:begin:gemini -->",
      end: "<!-- nix-super-skill:end:gemini -->",
    });
    expect(markersFor("codex")).toEqual({ begin: "<!-- nix-super-skill:begin -->", end: "<!-- nix-super-skill:end -->" });
    expect(markersFor("claude").begin).not.toBe(markersFor("gemini").begin);
  });

  it("merges mcpServers with the strict-JSON Gemini helper", () => {
    const { content, changed } = mergeGeminiConfig('{ "mcpServers": { "keep": { "command": "x" } } }\n', "nix-super-skill", {
      command: "node",
      args: ["cli.js", "mcp"],
    });
    expect(changed).toBe(true);
    expect(JSON.parse(content).mcpServers).toEqual({
      keep: { command: "x" },
      "nix-super-skill": { command: "node", args: ["cli.js", "mcp"] },
    });
    expect(mergeGeminiConfig(content, "nix-super-skill", { command: "node", args: ["cli.js", "mcp"] }).changed).toBe(false);
    expect(() => mergeGeminiConfig('{ "mcpServers": {}, }\n', "nix-super-skill", { command: "node" })).toThrow(/strict JSON/);
  });
});

describe("defaultInstallOptions", () => {
  it("reads GEMINI_CLI_HOME and treats an empty value as unset", () => {
    const previous = process.env["GEMINI_CLI_HOME"];
    try {
      process.env["GEMINI_CLI_HOME"] = "/tmp/gemini-home";
      expect(defaultInstallOptions(parseInstallArgs([]), "/cli.js").geminiCliHome).toBe("/tmp/gemini-home");
      process.env["GEMINI_CLI_HOME"] = "";
      expect(defaultInstallOptions(parseInstallArgs([]), "/cli.js").geminiCliHome).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env["GEMINI_CLI_HOME"];
      else process.env["GEMINI_CLI_HOME"] = previous;
    }
  });
});

describe("managed stdio registration", () => {
  it("drops stale remote selectors from the Gemini entry and keeps the rest", async () => {
    const settingsPath = join(home, ".gemini", "settings.json");
    await mkdir(join(home, ".gemini"), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify(
        {
          mcpServers: {
            "nix-super-skill": { url: "https://old.example/sse", httpUrl: "https://old.example/http", env: { TOKEN: "keep" } },
            other: { url: "https://other.example/sse" },
          },
        },
        null,
        2
      ) + "\n"
    );

    await install({ host: "gemini" });

    const merged = await readJson(settingsPath);
    const servers = merged["mcpServers"] as Record<string, any>;
    expect(servers["nix-super-skill"].url).toBeUndefined();
    expect(servers["nix-super-skill"].httpUrl).toBeUndefined();
    expect(servers["nix-super-skill"].env).toEqual({ TOKEN: "keep" });
    expect(servers["nix-super-skill"].command).toBe("/usr/bin/node");
    expect(servers["other"]).toEqual({ url: "https://other.example/sse" });

    const first = await readFile(settingsPath, "utf8");
    await install({ host: "gemini" });
    expect(await readFile(settingsPath, "utf8")).toBe(first);
  });

  it("drops stale remote selectors from the Claude entry and keeps the rest", async () => {
    const configPath = join(project, ".mcp.json");
    await writeFile(
      configPath,
      JSON.stringify(
        {
          mcpServers: {
            "nix-super-skill": { type: "sse", url: "https://old.example/sse", env: { TOKEN: "keep" } },
            other: { type: "sse", url: "https://other.example/sse" },
          },
        },
        null,
        2
      ) + "\n"
    );

    await install({ host: "claude", scope: "project" });

    const merged = await readJson(configPath);
    const servers = merged["mcpServers"] as Record<string, any>;
    expect(servers["nix-super-skill"]).toEqual({
      type: "stdio",
      command: "/usr/bin/node",
      args: [join(tempDir, "package", "dist", "cli.js"), "mcp"],
      env: { TOKEN: "keep" },
    });
    expect(servers["other"]).toEqual({ type: "sse", url: "https://other.example/sse" });
  });

  it("drops a stale remote selector from the OpenCode entry and keeps the rest", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify(
        {
          mcp: {
            servers: {
              "nix-super-skill": { type: "remote", url: "https://old.example/mcp", disabled: true },
              other: { type: "remote", url: "https://other.example/mcp" },
            },
          },
        },
        null,
        2
      ) + "\n"
    );

    await install();

    const merged = await readJson(configPath);
    const servers = (merged["mcp"] as any).servers;
    expect(servers["nix-super-skill"]).toEqual({
      type: "local",
      command: ["/usr/bin/node", join(tempDir, "package", "dist", "cli.js"), "mcp"],
      disabled: true,
    });
    expect(servers["other"]).toEqual({ type: "remote", url: "https://other.example/mcp" });
  });
});

describe("instruction blocks", () => {
  it("appends a managed block to an existing OpenCode AGENTS.md and is idempotent", async () => {
    const agents = join(home, ".config", "opencode", "AGENTS.md");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(agents, "# House rules\n\nKeep the build green.\n");

    await install();
    const first = await readFile(agents, "utf8");
    expect(first).toContain("# House rules");
    expect(first).toContain("Keep the build green.");
    expect(first).toContain("<!-- nix-super-skill:begin:opencode -->");
    expect(first).toContain("nix-super-skill_nix_*");
    expect(first.match(/<!-- nix-super-skill:begin:opencode -->/g)).toHaveLength(1);

    const second = await install();
    expect(await readFile(agents, "utf8")).toBe(first);
    expect(second.changes.find((change) => change.path === agents)?.action).toBe("unchanged");
  });

  it("updates a stale managed block in place", async () => {
    const agents = join(home, ".config", "opencode", "AGENTS.md");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(
      agents,
      "# Mine\n<!-- nix-super-skill:begin:opencode -->\nold directive\n<!-- nix-super-skill:end:opencode -->\n# After\n"
    );
    const report = await install();
    const updated = await readFile(agents, "utf8");
    expect(report.changes.find((change) => change.path === agents)?.action).toBe("updated");
    expect(updated).toContain("# Mine");
    expect(updated).toContain("# After");
    expect(updated).not.toContain("old directive");
    expect(updated.match(/<!-- nix-super-skill:begin:opencode -->/g)).toHaveLength(1);
  });

  it("rejects ambiguous markers without writing anything", async () => {
    const agents = join(home, ".config", "opencode", "AGENTS.md");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    const broken = "prefix\n<!-- nix-super-skill:begin:opencode -->\nold\n";
    await writeFile(agents, broken);
    await expect(install()).rejects.toThrow(/AGENTS\.md has 1 begin and 0 end markers/);
    expect(await readFile(agents, "utf8")).toBe(broken);
    expect(existsSync(agents + ".bak")).toBe(false);
    // Pre-flight: the MCP config, plugin and skill files were not written.
    expect(await snapshotTree(home)).toEqual([".config/opencode/AGENTS.md"]);

    const doubled =
      "<!-- nix-super-skill:begin:opencode -->a<!-- nix-super-skill:end:opencode -->\n<!-- nix-super-skill:begin:opencode -->b<!-- nix-super-skill:end:opencode -->\n";
    await writeFile(agents, doubled);
    await expect(install()).rejects.toThrow(/keep exactly one/);
    expect(await readFile(agents, "utf8")).toBe(doubled);
  });

  it("writes CLAUDE.md for Claude Code global and project installs", async () => {
    await install({ host: "claude" });
    const global = await readFile(join(home, ".claude", "CLAUDE.md"), "utf8");
    expect(global).toContain("<!-- nix-super-skill:begin:claude -->");
    expect(global).toContain("mcp__nix-super-skill__<tool>");
    expect(global).toContain("mcp__nix-super-skill__nix.eval");
    expect(global).toContain("mcp__nix-super-skill__nix_eval");
    expect(global).toContain("/mcp");

    await install({ host: "claude", scope: "project" });
    const projectFile = await readFile(join(project, "CLAUDE.md"), "utf8");
    expect(projectFile).toContain("<!-- nix-super-skill:begin:claude -->");
    expect(existsSync(join(project, ".claude", "CLAUDE.md"))).toBe(false);
  });

  it("keeps Codex and OpenCode blocks when both install into the project AGENTS.md", async () => {
    await install({ host: "codex", scope: "project" });
    await install({ host: "opencode", scope: "project" });
    const agents = await readFile(join(project, "AGENTS.md"), "utf8");
    // Codex keeps the original generic markers; OpenCode owns a :opencode block.
    expect(agents).toContain("<!-- nix-super-skill:begin -->");
    expect(agents).toContain("<!-- nix-super-skill:begin:opencode -->");
    expect(agents).toContain("nix.* (for example nix.eval)");
    expect(agents).toContain("nix-super-skill_nix_*");

    await install({ host: "codex", scope: "project" });
    await install({ host: "opencode", scope: "project" });
    expect(await readFile(join(project, "AGENTS.md"), "utf8")).toBe(agents);
  });
});

describe("Claude Code command files and hook", () => {
  it("installs a real command file for every catalog entry", async () => {
    const claudeDir = join(tempDir, "claude-config");
    const report = await install({ host: "claude", claudeConfigDir: claudeDir });
    for (const command of CLAUDE_SLASH_COMMANDS) {
      const file = join(claudeDir, "commands", claudeCommandFileName(command.name));
      expect(existsSync(file)).toBe(true);
      const content = await readFile(file, "utf8");
      expect(content.startsWith("---\n")).toBe(true);
      expect(content).toContain(CLAUDE_COMMAND_MARKER);
      expect(content).toContain(command.handler);
      expect(report.changes.find((change) => change.path === file)?.action).toBe("created");
    }
    // CLAUDE_CONFIG_DIR is honored: nothing lands in the default location.
    expect(existsSync(join(home, ".claude"))).toBe(false);
  });

  it("is idempotent and leaves unrelated user command files alone", async () => {
    const root = join(home, ".claude");
    const dir = join(root, "commands");
    await mkdir(dir, { recursive: true });
    const mine = "---\ndescription: mine\n---\n\nDo my thing.\n";
    await writeFile(join(dir, "my-command.md"), mine);

    await install({ host: "claude" });
    const first = await snapshotTree(root);
    const second = await install({ host: "claude" });

    expect(await snapshotTree(root)).toEqual(first);
    expect(
      second.changes.filter((change) => change.path.startsWith(dir)).every((change) => change.action === "unchanged")
    ).toBe(true);
    expect(await readFile(join(dir, "my-command.md"), "utf8")).toBe(mine);
  });

  it("skips a same-named file the user owns and refreshes a managed one with a backup", async () => {
    const target = join(home, ".claude", "commands", "nix-eval.md");
    await mkdir(join(home, ".claude", "commands"), { recursive: true });
    await writeFile(target, "my own nix-eval command\n");

    const first = await install({ host: "claude" });
    expect(first.changes.find((change) => change.path === target)?.action).toBe("skipped");
    expect(await readFile(target, "utf8")).toBe("my own nix-eval command\n");

    const stale = CLAUDE_COMMAND_MARKER + "\n# stale\n";
    await writeFile(target, stale);
    const second = await install({ host: "claude" });
    expect(second.changes.find((change) => change.path === target)?.action).toBe("updated");
    expect(await readFile(target + ".bak", "utf8")).toBe(stale);
    expect(await readFile(target, "utf8")).toContain("nix.eval");
  });

  it("installs project-scope commands under <cwd>/.claude/commands", async () => {
    await install({ host: "claude", scope: "project" });
    expect(existsSync(join(project, ".claude", "commands", "nix-eval.md"))).toBe(true);
    expect(existsSync(join(project, "commands"))).toBe(false);
    expect(existsSync(join(home, ".claude", "commands"))).toBe(false);
  });

  it("writes nothing on a dry run", async () => {
    const report = await install({ host: "claude", claudeHook: true, dryRun: true });
    expect(
      report.changes.some(
        (change) => change.path.endsWith(join("commands", "nix-eval.md")) && change.action === "created"
      )
    ).toBe(true);
    expect(report.changes.some((change) => change.path.endsWith("settings.json") && change.action === "created")).toBe(
      true
    );
    expect(await snapshotTree(home)).toEqual([]);
  });

  it("registers the opt-in hook without dropping existing settings or hooks", async () => {
    const settingsPath = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    const original =
      JSON.stringify(
        {
          permissions: { allow: ["Read"] },
          hooks: {
            UserPromptSubmit: [{ hooks: [{ type: "command", command: "echo existing" }] }],
            Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }],
          },
        },
        null,
        2
      ) + "\n";
    await writeFile(settingsPath, original);

    const withoutHook = await install({ host: "claude" });
    expect(withoutHook.changes.find((change) => change.path === settingsPath)).toBeUndefined();
    expect(await readFile(settingsPath, "utf8")).toBe(original);

    const report = await install({ host: "claude", claudeHook: true });
    expect(report.changes.find((change) => change.path === settingsPath)?.action).toBe("updated");
    expect(await readFile(settingsPath + ".bak", "utf8")).toBe(original);

    const settings = await readJson(settingsPath);
    expect(settings["permissions"]).toEqual({ allow: ["Read"] });
    const hooks = settings["hooks"] as any;
    expect(hooks.Stop).toEqual([{ hooks: [{ type: "command", command: "echo stop" }] }]);
    expect(hooks.UserPromptSubmit).toHaveLength(2);
    expect(hooks.UserPromptSubmit[0]).toEqual({ hooks: [{ type: "command", command: "echo existing" }] });
    expect(hooks.UserPromptSubmit[1].hooks[0]).toMatchObject({ type: "command", timeout: 10 });
    expect(hooks.UserPromptSubmit[1].hooks[0].command).toContain("claude-hook");
    expect(hooks.UserPromptSubmit[1].hooks[0].command).toContain(join(tempDir, "package", "dist", "cli.js"));

    const afterFirst = await readFile(settingsPath, "utf8");
    const second = await install({ host: "claude", claudeHook: true });
    expect(second.changes.find((change) => change.path === settingsPath)?.action).toBe("unchanged");
    expect(await readFile(settingsPath, "utf8")).toBe(afterFirst);
  });

  it("replaces its own hook entry when the CLI path changes", async () => {
    await install({ host: "claude", claudeHook: true });
    const settingsPath = join(home, ".claude", "settings.json");
    const otherCli = join(tempDir, "other", "dist", "cli.js");
    const report = await install({ host: "claude", claudeHook: true, cliPath: otherCli });
    expect(report.changes.find((change) => change.path === settingsPath)?.action).toBe("updated");
    const commands = ((await readJson(settingsPath))["hooks"] as any).UserPromptSubmit.flatMap((group: any) =>
      (group.hooks ?? [])
        .map((handler: any) => String(handler.command))
        .filter((command: string) => command.includes("claude-hook"))
    );
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain(otherCli);
  });

  it("rejects malformed settings.json during pre-flight and writes nothing", async () => {
    const settingsPath = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    const broken = '{ "hooks": ';
    await writeFile(settingsPath, broken);
    await expect(install({ host: "claude", claudeHook: true })).rejects.toThrow(/Cannot update .*settings\.json safely/);
    expect(await readFile(settingsPath, "utf8")).toBe(broken);
    expect(existsSync(join(home, ".claude", "commands"))).toBe(false);
    expect(existsSync(join(home, ".claude", ".claude.json"))).toBe(false);
  });
});

describe("Claude strict JSON configuration", () => {
  it("rejects a leading comment in .mcp.json and leaves it untouched", async () => {
    const configPath = join(project, ".mcp.json");
    const commented = '// keep me\n{\n  "mcpServers": {}\n}\n';
    await writeFile(configPath, commented);
    await expect(install({ host: "claude", scope: "project" })).rejects.toThrow(
      /Cannot update .*\.mcp\.json safely: comments are not allowed/
    );
    expect(await readFile(configPath, "utf8")).toBe(commented);
    // Pre-flight: no command files or instruction block were written.
    expect(existsSync(join(project, ".claude", "commands"))).toBe(false);
    expect(existsSync(join(project, "CLAUDE.md"))).toBe(false);
  });

  it("rejects a comment in the middle of a global ~/.claude.json", async () => {
    const configPath = join(home, ".claude", ".claude.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    const commented = '{\n  // between key and value\n  "mcpServers": {}\n}\n';
    await writeFile(configPath, commented);
    await expect(install({ host: "claude" })).rejects.toThrow(/comments are not allowed/);
    expect(await readFile(configPath, "utf8")).toBe(commented);
  });

  it("rejects a comments-only config", async () => {
    const configPath = join(project, ".mcp.json");
    const commentsOnly = "// only a comment\n";
    await writeFile(configPath, commentsOnly);
    await expect(install({ host: "claude", scope: "project" })).rejects.toThrow(/Cannot update .*\.mcp\.json safely/);
    expect(await readFile(configPath, "utf8")).toBe(commentsOnly);
  });

  it("rejects a commented settings.json untouched, with no backup", async () => {
    const settingsPath = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    const commented = '{\n  // keep this\n  "theme": "dark"\n}\n';
    await writeFile(settingsPath, commented);
    await expect(install({ host: "claude", claudeHook: true })).rejects.toThrow(
      /Cannot update .*settings\.json safely: comments are not allowed/
    );
    expect(await readFile(settingsPath, "utf8")).toBe(commented);
    expect(existsSync(settingsPath + ".bak")).toBe(false);
    // Pre-flight: the hook was not registered and no command file was written.
    expect(existsSync(join(home, ".claude", "commands"))).toBe(false);
  });

  it("rejects a settings.json with a trailing comma", async () => {
    const settingsPath = join(home, ".claude", "settings.json");
    await mkdir(join(home, ".claude"), { recursive: true });
    const trailing = '{\n  "theme": "dark",\n}\n';
    await writeFile(settingsPath, trailing);
    await expect(install({ host: "claude", claudeHook: true })).rejects.toThrow(
      /trailing commas are not allowed in Claude Code JSON configuration/
    );
    expect(await readFile(settingsPath, "utf8")).toBe(trailing);
    expect(existsSync(settingsPath + ".bak")).toBe(false);
  });

  it("reports an actionable error for a trailing comma in .mcp.json", async () => {
    const configPath = join(project, ".mcp.json");
    const trailing = '{\n  "mcpServers": {},\n}\n';
    await writeFile(configPath, trailing);
    await expect(install({ host: "claude", scope: "project" })).rejects.toThrow(
      /trailing commas are not allowed in Claude Code JSON configuration/
    );
    expect(await readFile(configPath, "utf8")).toBe(trailing);
  });

  it("accepts strict JSON, preserves other servers, and is byte-identical on reinstall", async () => {
    const configPath = join(project, ".mcp.json");
    await writeFile(
      configPath,
      JSON.stringify({ theme: "dark", mcpServers: { keep: { command: "x" } } }, null, 2) + "\n"
    );
    await install({ host: "claude", scope: "project" });
    const first = await readFile(configPath, "utf8");
    const parsed = JSON.parse(first);
    expect(parsed.theme).toBe("dark");
    expect(parsed.mcpServers.keep).toEqual({ command: "x" });
    expect(parsed.mcpServers["nix-super-skill"].type).toBe("stdio");
    await install({ host: "claude", scope: "project" });
    expect(await readFile(configPath, "utf8")).toBe(first);
  });
});

describe("config merge helpers", () => {
  it("merges into an empty object and preserves trailing newline", () => {
    const { content, changed } = mergeOpenCodeConfig("{}\n", "nix-super-skill", { type: "local" });
    expect(changed).toBe(true);
    expect(parseJsonc(content)).toEqual({ mcp: { servers: { "nix-super-skill": { type: "local" } } } });
    expect(content.endsWith("\n")).toBe(true);
  });

  it("reports no change for an identical entry", () => {
    const entry = { type: "local", command: ["node", "cli.js", "mcp"] };
    const first = mergeOpenCodeConfig("{}\n", "nix-super-skill", entry);
    const second = mergeOpenCodeConfig(first.content, "nix-super-skill", entry);
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("replaces an existing entry in place", () => {
    const original = '{\n  "mcp": {\n    "servers": {\n      "nix-super-skill": {\n        "type": "local",\n        "command": [\n          "old"\n        ]\n      }\n    }\n  }\n}\n';
    const { content } = mergeOpenCodeConfig(original, "nix-super-skill", { type: "local", command: ["new"] });
    expect(parseJsonc<any>(content).mcp.servers["nix-super-skill"].command).toEqual(["new"]);
  });

  it("merges Claude mcpServers without dropping others", () => {
    const { content } = mergeClaudeConfig('{ "mcpServers": { "keep": { "command": "x" } } }\n', "nix-super-skill", {
      command: "node",
    });
    expect(parseJsonc<any>(content).mcpServers).toEqual({
      keep: { command: "x" },
      "nix-super-skill": { command: "node" },
    });
  });

  it("rejects commented and trailing-comma Claude input but keeps OpenCode JSONC", () => {
    expect(() => mergeClaudeSettings('{\n  // c\n  "a": 1\n}\n', "node cli.js claude-hook")).toThrow(
      /comments are not allowed/
    );
    expect(() => mergeClaudeSettings('{\n  "a": 1,\n}\n', "node cli.js claude-hook")).toThrow(
      /trailing commas are not allowed/
    );
    expect(() => mergeClaudeConfig('{"a": 1,}', "x", {})).toThrow(/trailing commas are not allowed/);
    const opencode = mergeOpenCodeConfig('{\n  "a": 1,\n}\n', "x", { type: "local" }, { jsonc: true });
    expect(parseJsonc(opencode.content, { allowTrailingCommas: true })).toEqual({
      a: 1,
      mcp: { servers: { x: { type: "local" } } },
    });
  });

  it("keeps a user hook that merely mentions claude-hook", () => {
    const userHandler = { type: "command", command: "echo claude-hook" };
    const original =
      JSON.stringify({ hooks: { UserPromptSubmit: [{ hooks: [userHandler] }] } }, null, 2) + "\n";
    const { content } = mergeClaudeSettings(original, "/usr/bin/node /pkg/dist/cli.js claude-hook");
    const handlers = JSON.parse(content).hooks.UserPromptSubmit.flatMap((group: any) => group.hooks);
    expect(handlers).toContainEqual(userHandler);
    expect(handlers.filter((handler: any) => String(handler.command).endsWith("cli.js claude-hook"))).toHaveLength(1);
  });

  it("rejects comments in Claude configs but keeps JSONC support for OpenCode", () => {
    expect(() => mergeClaudeConfig('// c\n{}\n', "x", { command: "node" })).toThrow(/comments are not allowed/);
    expect(() => mergeClaudeConfig('{\n  // mid\n  "mcpServers": {}\n}\n', "x", { command: "node" })).toThrow(
      /comments are not allowed/
    );
    const opencode = mergeOpenCodeConfig('// c\n{}\n', "x", { type: "local" }, { jsonc: true });
    expect(opencode.content).toContain("// c");
    expect(parseJsonc(opencode.content)).toEqual({ mcp: { servers: { x: { type: "local" } } } });
  });

  it("merges Codex TOML tables and preserves other tables", () => {
    const original = 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other"\n';
    const first = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(first.changed).toBe(true);
    expect(first.content).toContain('model = "gpt-5"');
    expect(first.content).toContain("[mcp_servers.other]");
    expect(first.content).toContain('[mcp_servers.nix-super-skill]\ncommand = "/usr/bin/node"\nargs = ["/cli.js", "mcp"]');

    const second = mergeCodexToml(first.content, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(second.changed).toBe(false);

    const updated = mergeCodexToml(first.content, "nix-super-skill", "/usr/bin/node2", ["/cli.js", "mcp"]);
    expect(updated.changed).toBe(true);
    expect(updated.content).toContain('command = "/usr/bin/node2"');
    expect(updated.content.match(/\[mcp_servers\.nix-super-skill\]/g)).toHaveLength(1);
    expect(updated.content).toContain("[mcp_servers.other]");
  });

  it("updates a table whose header has a trailing comment instead of duplicating it", () => {
    const original = '[mcp_servers.other]\ncommand = "other"\n\n[mcp_servers.nix-super-skill] # my comment\ncommand = "old"\nenv = { FOO = "bar" }\n';
    const { content, changed } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(changed).toBe(true);
    expect(content.match(/\[mcp_servers\.nix-super-skill\]/g)).toHaveLength(1);
    expect(content).not.toContain("# my comment");
    expect(content).toContain('command = "/usr/bin/node"');
    expect(content).toContain('args = ["/cli.js", "mcp"]');
    expect(content).toContain('env = { FOO = "bar" }');
    expect(content).toContain("[mcp_servers.other]");
    expect(mergeCodexToml(content, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]).changed).toBe(false);
  });

  it("updates a quoted table header with a trailing comment", () => {
    const original = '[mcp_servers."nix-super-skill"] # quoted\ncommand = "old"\n';
    const { content } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(content.match(/mcp_servers\."?nix-super-skill"?\]/g)).toHaveLength(1);
    expect(content).toContain('command = "/usr/bin/node"');
  });

  it("updates a single-quoted table header in place instead of duplicating it", () => {
    const original = "[mcp_servers.'nix-super-skill'] # single-quoted\ncommand = 'old'\n";
    const { content, changed } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(changed).toBe(true);
    expect(content.match(/\[mcp_servers\./g)).toHaveLength(1);
    expect(content).toContain("[mcp_servers.nix-super-skill]");
    expect(content).toContain('command = "/usr/bin/node"');
    expect(mergeCodexToml(content, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]).changed).toBe(false);
  });
  it("rejects an inline root mcp_servers key without rewriting", () => {
    const original = 'mcp_servers = { "nix-super-skill" = { command = "old" } }\n';
    expect(() => mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"])).toThrow(
      /root-level key/
    );
  });

  it("rejects a server defined as a key under [mcp_servers]", () => {
    const original = '[mcp_servers]\nnix-super-skill = { command = "old" }\n';
    expect(() => mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"])).toThrow(
      /move it to its own/
    );
  });

  it("rejects an unclosed table header", () => {
    expect(() => mergeCodexToml("[mcp_servers.other\ncommand = \"x\"\n", "nix-super-skill", "/usr/bin/node", ["/cli.js"])).toThrow(
      /invalid TOML table header on line 1/
    );
  });

  it("rejects a TOML file with an existing duplicate table", () => {
    const original = "[mcp_servers.other]\ncommand = \"x\"\n[mcp_servers.other]\ncommand = \"y\"\n";
    expect(() => mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js"])).toThrow(/duplicate TOML table/);
  });

  it("keeps CRLF line endings when rewriting", () => {
    const original = "[mcp_servers.nix-super-skill]\r\ncommand = \"old\"\r\n";
    const { content } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js", "mcp"]);
    expect(content).toContain("\r\n");
    expect(content).not.toMatch(/[^\r]\n/);
  });
  it("keeps a single managed AGENTS.md block", () => {
    const block = "<!-- nix-super-skill:begin -->\nnew\n<!-- nix-super-skill:end -->";
    const original = "# Notes\n\n<!-- nix-super-skill:begin -->\nold\n<!-- nix-super-skill:end -->\n";
    const merged = mergeManagedBlock(original, block);
    expect(merged.content).toBe("# Notes\n\n" + block + "\n");
    expect(mergeManagedBlock(merged.content, block).changed).toBe(false);
  });

  it("merges Claude settings hooks idempotently", () => {
    const first = mergeClaudeSettings("{}\n", "node cli.js claude-hook");
    expect(first.changed).toBe(true);
    const parsed = JSON.parse(first.content);
    expect(parsed.hooks.UserPromptSubmit[0].hooks[0]).toEqual({
      type: "command",
      command: "node cli.js claude-hook",
      timeout: 10,
    });
    const second = mergeClaudeSettings(first.content, "node cli.js claude-hook");
    expect(second.changed).toBe(false);
    expect(second.content).toBe(first.content);
  });

  it("keeps unrelated UserPromptSubmit hooks and replaces only its own", () => {
    const original =
      JSON.stringify(
        {
          hooks: {
            UserPromptSubmit: [
              {
                matcher: "x",
                hooks: [
                  { type: "command", command: "other" },
                  { type: "command", command: "node cli.js claude-hook" },
                ],
              },
            ],
          },
        },
        null,
        2
      ) + "\n";
    const { content, changed } = mergeClaudeSettings(original, "node new.js claude-hook --always");
    expect(changed).toBe(true);
    const groups = JSON.parse(content).hooks.UserPromptSubmit;
    expect(groups[0]).toEqual({ matcher: "x", hooks: [{ type: "command", command: "other" }] });
    expect(groups[1].hooks[0].command).toBe("node new.js claude-hook --always");
  });

  it("rejects malformed Claude settings and hook shapes", () => {
    expect(() => mergeClaudeSettings("{", "x")).toThrow();
    expect(() => mergeClaudeSettings('{"hooks": []}', "x")).toThrow("hooks must be a JSON object");
    expect(() => mergeClaudeSettings('{"hooks": {"UserPromptSubmit": {}}}', "x")).toThrow("must be a JSON array");
  });

  it("quotes hook command paths for the shell", () => {
    expect(shellQuote("/usr/bin/node")).toBe("/usr/bin/node");
    expect(shellQuote("/home/a b/node")).toBe("'/home/a b/node'");
    expect(shellQuote("/it's/node")).toBe("'/it'\\''s/node'");
    expect(claudeHookCommand("/usr/bin/node", "/tmp/x y/cli.js")).toBe("/usr/bin/node '/tmp/x y/cli.js' claude-hook");
  });

  it("only manages command files it wrote", () => {
    expect(mergeManagedCommand(undefined, "A")).toEqual({ content: "A", changed: true });
    expect(mergeManagedCommand("A", "A").changed).toBe(false);
    const userFile = mergeManagedCommand("mine", "A");
    expect(userFile).toMatchObject({ content: "mine", changed: false });
    expect(userFile.skipped).toContain("left untouched");
    expect(mergeManagedCommand(CLAUDE_COMMAND_MARKER + "\nold", "A")).toEqual({ content: "A", changed: true });
  });
});

describe("JSONC separator insertion", () => {
  const entry = { command: "/usr/bin/node", args: ["cli.js", "mcp"] };

  const claudeCases = [
    {
      name: "plain JSON",
      strict: true,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" }\n  }\n}\n',
    },
    {
      name: "own-line comment before the closing brace",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" }\n    // keep this server\n  }\n}\n',
    },
    {
      name: "same-line comment after the last value",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" } // keep\n  }\n}\n',
    },
    {
      name: "block comment before the closing brace",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" }\n    /* keep */\n  }\n}\n',
    },
    {
      name: "same-line comment containing a comma",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" } // keep, for later\n  }\n}\n',
    },
    {
      name: "own-line comment containing a comma",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" }\n    // keep, for later\n  }\n}\n',
    },
    {
      name: "block comment containing a comma",
      strict: false,
      text: '{\n  "mcpServers": {\n    "other": { "command": "x" }\n    /* keep, for later */\n  }\n}\n',
    },
    { name: "empty object", strict: true, text: '{ "mcpServers": {} }\n' },
  ];

  for (const { name, strict, text } of claudeCases) {
    it("Claude .mcp.json: " + name, () => {
      if (!strict) {
        // Claude Code configs are strict JSON; commented input is rejected untouched.
        expect(() => mergeClaudeConfig(text, "nix-super-skill", entry)).toThrow(/comments are not allowed/);
        return;
      }
      const first = mergeClaudeConfig(text, "nix-super-skill", entry);
      expect(first.changed).toBe(true);
      const parsed = parseJsonc<any>(first.content);
      expect(parsed.mcpServers["nix-super-skill"]).toEqual(entry);
      if (name !== "empty object") expect(parsed.mcpServers.other).toEqual({ command: "x" });
      if (strict) expect(() => JSON.parse(first.content)).not.toThrow();
      // A comma inside a comment must never become the object separator.
      expect(first.content).not.toContain(",,");
      expect(first.content).not.toMatch(/\n\s*,/);
      const second = mergeClaudeConfig(first.content, "nix-super-skill", entry);
      expect(second.changed).toBe(false);
      expect(second.content).toBe(first.content);
    });
  }

  const openCodeCases = [
    {
      name: "plain JSON",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n    }\n  }\n}\n',
    },
    {
      name: "own-line comment before the closing brace",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n      // keep this server\n    }\n  }\n}\n',
    },
    {
      name: "same-line comment after the last value",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" } // keep\n    }\n  }\n}\n',
    },
    {
      name: "trailing comma and comment",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" },\n      // keep\n    }\n  }\n}\n',
    },
    {
      name: "block comment before the closing brace",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n      /* keep */\n    }\n  }\n}\n',
    },
    {
      name: "same-line comment containing a comma",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" } // keep, for later\n    }\n  }\n}\n',
    },
    {
      name: "own-line comment containing a comma",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n      // keep, for later\n    }\n  }\n}\n',
    },
    {
      name: "block comment containing a comma",
      text: '{\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n      /* keep, for later */\n    }\n  }\n}\n',
    },
    { name: "empty servers object", text: '{ "mcp": { "servers": {} } }\n' },
  ];

  for (const { name, text } of openCodeCases) {
    it("OpenCode opencode.jsonc: " + name, () => {
      const first = mergeOpenCodeConfig(text, "nix-super-skill", entry, { jsonc: true });
      expect(first.changed).toBe(true);
      const parsed = parseJsonc<any>(first.content, { allowTrailingCommas: true });
      expect(parsed.mcp.servers["nix-super-skill"]).toEqual(entry);
      if (name !== "empty servers object") expect(parsed.mcp.servers.other).toEqual({ command: "x" });
      // A comma inside a comment must never become the object separator.
      expect(first.content).not.toContain(",,");
      expect(first.content).not.toMatch(/\n\s*,/);
      const second = mergeOpenCodeConfig(first.content, "nix-super-skill", entry, { jsonc: true });
      expect(second.changed).toBe(false);
      expect(second.content).toBe(first.content);
    });
  }

  it("installs into an opencode.jsonc whose servers object ends with a comment", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.jsonc");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    const original =
      '{\n  "theme": "dark",\n  "mcp": {\n    "servers": {\n      "other": { "command": "x" }\n      // keep this server\n    }\n  }\n}\n';
    await writeFile(configPath, original);

    const first = await install();
    expect(first.changes.find((change) => change.path === configPath)?.action).toBe("updated");
    const updated = await readFile(configPath, "utf8");
    const parsed = parseJsonc<any>(updated);
    expect(parsed.theme).toBe("dark");
    expect(parsed.mcp.servers.other).toEqual({ command: "x" });
    expect(parsed.mcp.servers["nix-super-skill"].type).toBe("local");
    expect(updated).toContain("// keep this server");

    const second = await install();
    expect(second.changes.find((change) => change.path === configPath)?.action).toBe("unchanged");
    expect(await readFile(configPath, "utf8")).toBe(updated);
  });
});

describe("review regressions", () => {
  it("rejects non-string object keys", () => {
    expect(() => mergeOpenCodeConfig("{ true: 1 }\n", "nix-super-skill", { type: "local" })).toThrow(
      "Object keys must be strings"
    );
  });

  it("accepts trailing commas only in JSONC mode and never doubles the separator", () => {
    const jsonc = '{\n  "a": 1,\n}\n';
    expect(() => mergeOpenCodeConfig(jsonc, "probe", { y: 1 })).toThrow();
    const merged = mergeOpenCodeConfig(jsonc, "probe", { y: 1 }, { jsonc: true });
    expect(merged.content).not.toContain(",,");
    expect(parseJsonc<any>(merged.content, { allowTrailingCommas: true })).toEqual({
      a: 1,
      mcp: { servers: { probe: { y: 1 } } },
    });
  });

  it("installs into opencode.jsonc with trailing commas but keeps opencode.json strict", async () => {
    const base = join(home, ".config", "opencode");
    await mkdir(base, { recursive: true });
    await writeFile(join(base, "opencode.jsonc"), '{\n  // keep\\n  "theme": "dark",\n}\n'.replace("\\\\n", "\n"));
    const report = await install();
    const jsoncPath = join(base, "opencode.jsonc");
    expect(report.changes.find((change) => change.path === jsoncPath)?.action).toBe("updated");
    const updated = await readFile(jsoncPath, "utf8");
    expect(updated).toContain("// keep");
    expect(updated).toContain('"nix-super-skill"');

    const other = join(tempDir, "strict");
    await mkdir(join(other, ".config", "opencode"), { recursive: true });
    await writeFile(join(other, ".config", "opencode", "opencode.json"), '{ "theme": "dark", }\n');
    await expect(
      runInstall(
        options({ home: other }),
        { sourceDir }
      )
    ).rejects.toThrow(/Cannot update .*opencode\.json safely/);
    expect(await readFile(join(other, ".config", "opencode", "opencode.json"), "utf8")).toBe('{ "theme": "dark", }\n');
  });

  it("preserves unmanaged OpenCode fields and stays unchanged on a second run", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(
      configPath,
      JSON.stringify(
        { mcp: { servers: { "nix-super-skill": { type: "local", command: ["node", "cli.js", "mcp"], disabled: true } } } },
        null,
        2
      ) + "\n"
    );
    const first = await install();
    expect(first.changes.find((change) => change.path === configPath)?.action).toBe("updated");
    const config = await readJson(configPath);
    expect((config["mcp"] as any).servers["nix-super-skill"]).toEqual({
      type: "local",
      command: ["/usr/bin/node", join(tempDir, "package", "dist", "cli.js"), "mcp"],
      disabled: true,
    });
    const second = await install();
    expect(second.changes.find((change) => change.path === configPath)?.action).toBe("unchanged");
  });

  it("preserves unmanaged Claude server fields", async () => {
    const configPath = join(project, ".mcp.json");
    await writeFile(
      configPath,
      JSON.stringify(
        { mcpServers: { "nix-super-skill": { type: "stdio", command: "/usr/bin/node", args: ["old", "mcp"], env: { TOKEN: "x" } } } },
        null,
        2
      ) + "\n"
    );
    await install({ host: "claude", scope: "project" });
    const config = await readJson(configPath);
    expect((config["mcpServers"] as any)["nix-super-skill"]).toEqual({
      type: "stdio",
      command: "/usr/bin/node",
      args: [join(tempDir, "package", "dist", "cli.js"), "mcp"],
      env: { TOKEN: "x" },
    });
  });

  it("does not replace a table whose name is one quoted segment", () => {
    const original = '["mcp_servers.nix-super-skill"]\ncommand = "flat"\n';
    const { content } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js"]);
    expect(content).toContain('["mcp_servers.nix-super-skill"]\ncommand = "flat"');
    expect(content).toContain('[mcp_servers.nix-super-skill]\ncommand = "/usr/bin/node"');
  });

  it("rejects a TOML key without a value but accepts a commented value", () => {
    expect(() => mergeCodexToml("model = # comment\n", "nix-super-skill", "/usr/bin/node", ["/cli.js"])).toThrow(
      /missing TOML value/
    );
    const { content } = mergeCodexToml('model = "gpt-5" # keep\n', "nix-super-skill", "/usr/bin/node", ["/cli.js"]);
    expect(content).toContain('model = "gpt-5" # keep');
  });

  it("rejects a single-quoted server key under [mcp_servers]", () => {
    expect(() =>
      mergeCodexToml("[mcp_servers]\n'nix-super-skill' = { command = 'x' }\n", "nix-super-skill", "/usr/bin/node", ["/cli.js"])
    ).toThrow(/move it to its own/);
  });

  it("replaces quoted command and args keys without duplicates", () => {
    const original = '[mcp_servers.nix-super-skill]\n"command" = "old"\n"args" = ["old"]\n';
    const { content } = mergeCodexToml(original, "nix-super-skill", "/usr/bin/node", ["/cli.js"]);
    expect(content.match(/command\s*=/g)).toHaveLength(1);
    expect(content.match(/args\s*=/g)).toHaveLength(1);
    expect(content).toContain('command = "/usr/bin/node"');
  });

  it("respects CODEX_HOME for global Codex installs", async () => {
    const codexHome = join(tempDir, "custom-codex");
    await install({ host: "codex", codexHome });
    expect(existsSync(join(codexHome, "config.toml"))).toBe(true);
    expect(existsSync(join(codexHome, "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    expect(existsSync(join(home, ".codex"))).toBe(false);
  });

  it("refuses incomplete or duplicated AGENTS.md markers without writing", async () => {
    const agents = join(home, ".codex", "AGENTS.md");
    await mkdir(join(home, ".codex"), { recursive: true });
    const broken = "prefix\n<!-- nix-super-skill:begin -->\nold\n";
    await writeFile(agents, broken);
    await expect(install({ host: "codex" })).rejects.toThrow(/1 begin and 0 end markers/);
    expect(await readFile(agents, "utf8")).toBe(broken);

    const doubled =
      "<!-- nix-super-skill:begin -->a<!-- nix-super-skill:end -->\n<!-- nix-super-skill:begin -->b<!-- nix-super-skill:end -->\n";
    await writeFile(agents, doubled);
    await expect(install({ host: "codex" })).rejects.toThrow(/keep exactly one/);
    expect(await readFile(agents, "utf8")).toBe(doubled);
  });

  it("writes the project AGENTS.md at the project root", async () => {
    await install({ host: "codex", scope: "project" });
    expect(existsSync(join(project, "AGENTS.md"))).toBe(true);
    expect(existsSync(join(project, ".codex", "AGENTS.md"))).toBe(false);
    expect(existsSync(join(project, ".codex", "config.toml"))).toBe(true);
  });

  it("backs up a skill file only when --force overwrites it", async () => {
    await install();
    const skillPath = join(home, ".config", "opencode", "skills", "nix-super-skill", "SKILL.md");
    await writeFile(skillPath, "customized");
    const dry = await install({ force: true, dryRun: true });
    expect(dry.changes.find((change) => change.path === skillPath)?.action).toBe("updated");
    expect(existsSync(skillPath + ".bak")).toBe(false);
    const skipped = await install();
    expect(skipped.changes.find((change) => change.path === skillPath)?.action).toBe("skipped");
    expect(existsSync(skillPath + ".bak")).toBe(false);
    await install({ force: true });
    expect(await readFile(skillPath + ".bak", "utf8")).toBe("customized");
    expect(await readFile(skillPath, "utf8")).toBe(SKILL_MD);
  });

  it("preserves the config file mode when rewriting", async () => {
    await install();
    const configPath = join(home, ".config", "opencode", "opencode.json");
    const config = await readJson(configPath);
    ((config["mcp"] as any).servers["nix-super-skill"] as any).command = ["old"];
    await writeFile(configPath, JSON.stringify(config, null, 2) + "\n");
    await chmod(configPath, 0o600);
    const report = await install();
    expect(report.changes.find((change) => change.path === configPath)?.action).toBe("updated");
    expect(((await stat(configPath)).mode & 0o777).toString(8)).toBe("600");
  });

  it("detects transient npx and bunx install paths", () => {
    expect(isTransientInstallPath("/home/u/.npm/_npx/abc/node_modules/nix-super-skill/dist/cli.js")).toBe(true);
    expect(isTransientInstallPath("/home/u/.bun/install/cache/_bunx/x/dist/cli.js")).toBe(true);
    expect(isTransientInstallPath("/usr/lib/node_modules/nix-super-skill/dist/cli.js")).toBe(false);
    expect(isTransientInstallPath("/home/u/project/node_modules/nix-super-skill/dist/cli.js")).toBe(false);
  });
});