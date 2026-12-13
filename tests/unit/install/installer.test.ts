import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InstallOptions,
  mergeClaudeConfig,
  mergeCodexToml,
  mergeManagedBlock,
  mergeOpenCodeConfig,
  parseInstallArgs,
  parseJsonc,
  runInstall,
} from "../../../src/install/installer.js";

let tempDir: string;
let sourceDir: string;
let home: string;
let project: string;

const SKILL_MD = "---\nname: nix-super-skill\ndescription: test skill\n---\n\n# Skill\n";
const USAGE_MD = "# Agent Usage Contract\n\nTest usage.\n";

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "installer-test-"));
  sourceDir = join(tempDir, "package");
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  await mkdir(join(sourceDir, ".opencode", "skills", "nix-super-skill"), { recursive: true });
  await mkdir(join(sourceDir, ".opencode", "skill", "nix-super-skill"), { recursive: true });
  await writeFile(join(sourceDir, ".opencode", "skills", "nix-super-skill", "SKILL.md"), SKILL_MD);
  await writeFile(join(sourceDir, ".opencode", "skill", "nix-super-skill", "USAGE.md"), USAGE_MD);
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
    expect(parseInstallArgs([])).toEqual({ host: "opencode", scope: "global", dryRun: false, force: false });
  });

  it("parses every supported flag", () => {
    expect(parseInstallArgs(["--host", "codex", "--project", "--dry-run", "--force"])).toEqual({
      host: "codex",
      scope: "project",
      dryRun: true,
      force: true,
    });
  });

  it("rejects unknown hosts and options", () => {
    expect(() => parseInstallArgs(["--host", "vim"])).toThrow("--host requires one of");
    expect(() => parseInstallArgs(["--wat"])).toThrow("Unknown install option: --wat");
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
    const second = await install();
    expect(await readFile(configPath, "utf8")).toBe(first);
    expect(second.changes.every((change) => change.action === "unchanged")).toBe(true);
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
      ".config/opencode/opencode.json",
      ".config/opencode/skills/nix-super-skill/SKILL.md",
      ".config/opencode/skills/nix-super-skill/USAGE.md",
    ]);
    expect(existsSync(configRoot)).toBe(true);
    expect(await snapshotTree(project)).toEqual([]);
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
});
