// Smoke test for the real CLI: runs install --dry-run and a real install into a
// temporary HOME, then inspects the resulting config and skill files.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..", "..");
const cli = join(root, "dist", "cli.js");

let tempDir: string;
let home: string;
let project: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "install-smoke-"));
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

function runCli(args: string[]): string {
  return execFileSync(process.execPath, [cli, ...args], {
    cwd: project,
    env: {
      ...process.env,
      HOME: home,
      // Pin the host config locations so an outer environment cannot leak in.
      XDG_CONFIG_HOME: join(home, ".config"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
    },
    encoding: "utf8",
  });
}

describe("install CLI smoke test", () => {
  it("dry run prints a plan and writes nothing", () => {
    const output = runCli(["install", "--dry-run"]);
    expect(output).toContain("dry run");
    expect(output).toContain("opencode.json");
    expect(existsSync(join(home, ".config"))).toBe(false);
    expect(existsSync(join(project, "opencode.json"))).toBe(false);
  });

  it("installs for OpenCode into a temporary HOME", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.json");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(configPath, '{ "theme": "dark" }\n');

    const output = runCli(["install"]);
    expect(output).toContain("created");
    expect(output).toContain("updated");

    const config = JSON.parse(await readFile(configPath, "utf8"));
    expect(config.theme).toBe("dark");
    expect(config.mcp.servers["nix-super-skill"]).toEqual({
      type: "local",
      command: [process.execPath, cli, "mcp"],
    });
    expect(existsSync(configPath + ".bak")).toBe(true);
    expect(await readFile(configPath + ".bak", "utf8")).toBe('{ "theme": "dark" }\n');
    expect(await readFile(join(home, ".config", "opencode", "skills", "nix-super-skill", "SKILL.md"), "utf8")).toContain(
      "name: nix-super-skill"
    );
    expect(existsSync(join(home, ".config", "opencode", "skills", "nix-super-skill", "USAGE.md"))).toBe(true);

    const pluginDir = join(home, ".config", "opencode", "plugins", "nix-super-skill");
    expect(await readFile(join(pluginDir, "index.js"), "utf8")).toContain("./dist/integrations/opencode/plugin.js");
    expect(existsSync(join(pluginDir, "dist", "integrations", "opencode", "plugin.js"))).toBe(true);
    expect(existsSync(join(pluginDir, ".opencode", "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
    const agents = await readFile(join(home, ".config", "opencode", "AGENTS.md"), "utf8");
    expect(agents).toContain("<!-- nix-super-skill:begin:opencode -->");
    expect(agents).toContain("nix-super-skill_nix_*");

    const second = runCli(["install"]);
    expect(second).not.toContain("created");
    expect(second).toContain("unchanged");
    expect(JSON.parse(await readFile(configPath, "utf8")).mcp.servers["nix-super-skill"].command).toEqual([
      process.execPath,
      cli,
      "mcp",
    ]);
    expect(await readFile(join(home, ".config", "opencode", "AGENTS.md"), "utf8")).toBe(agents);
  });

  it("registers MCP but skips the plugin with --no-plugin", async () => {
    runCli(["install", "--no-plugin"]);
    expect(existsSync(join(home, ".config", "opencode", "plugins"))).toBe(false);
    const config = JSON.parse(await readFile(join(home, ".config", "opencode", "opencode.json"), "utf8"));
    expect(config.mcp.servers["nix-super-skill"].type).toBe("local");
    // The instruction block is independent of plugin registration.
    expect(existsSync(join(home, ".config", "opencode", "AGENTS.md"))).toBe(true);
  });

  it("installs Claude Code command files and the opt-in hook into an isolated CLAUDE_CONFIG_DIR", async () => {
    const claudeDir = join(home, ".claude");
    await mkdir(claudeDir, { recursive: true });
    await writeFile(join(claudeDir, "settings.json"), JSON.stringify({ theme: "dark" }, null, 2) + "\n");

    const output = runCli(["install", "--host", "claude", "--claude-hook"]);
    expect(output).toContain("commands");
    const commandsDir = join(claudeDir, "commands");
    expect(existsSync(join(commandsDir, "nix-eval.md"))).toBe(true);
    expect(existsSync(join(commandsDir, "nix-flake-init.md"))).toBe(true);
    expect(existsSync(join(commandsDir, "nix:eval.md"))).toBe(false);
    const evalCommand = await readFile(join(commandsDir, "nix-eval.md"), "utf8");
    expect(evalCommand).toContain("allowed-tools: mcp__nix-super-skill__nix*");
    expect(evalCommand).toContain("nix.eval");
    expect(evalCommand).toContain("mcp__nix-super-skill__nix_eval");

    const settings = JSON.parse(await readFile(join(claudeDir, "settings.json"), "utf8"));
    expect(settings.theme).toBe("dark");
    expect(settings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toContain("claude-hook");
    // Idempotency of the same install is covered by the installer unit tests.
  });

  it("installs a project-scope Codex config", async () => {
    runCli(["install", "--host", "codex", "--project"]);
    const toml = await readFile(join(project, ".codex", "config.toml"), "utf8");
    expect(toml).toContain("[mcp_servers.nix-super-skill]");
    expect(toml).toContain('command = ' + JSON.stringify(process.execPath));
    expect(existsSync(join(project, ".codex", "skills", "nix-super-skill", "SKILL.md"))).toBe(true);
  });
  it("rejects a malformed Codex config through the real CLI and leaves it untouched", async () => {
    const configPath = join(project, ".codex", "config.toml");
    await mkdir(join(project, ".codex"), { recursive: true });
    const broken = "[mcp_servers.other\ncommand = \"x\"\n";
    await writeFile(configPath, broken);
    expect(() => runCli(["install", "--host", "codex", "--project"])).toThrow();
    expect(await readFile(configPath, "utf8")).toBe(broken);
  });

  it("installs into an existing opencode.jsonc with comments and trailing commas", async () => {
    const configPath = join(home, ".config", "opencode", "opencode.jsonc");
    await mkdir(join(home, ".config", "opencode"), { recursive: true });
    await writeFile(configPath, '{\n  // keep this comment\n  "theme": "dark",\n}\n');
    runCli(["install"]);
    const updated = await readFile(configPath, "utf8");
    expect(updated).toContain("// keep this comment");
    expect(updated).not.toContain(",,");
    expect(updated).toContain('"nix-super-skill"');
  });});
