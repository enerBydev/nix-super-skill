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
    env: { ...process.env, HOME: home },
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

    const second = runCli(["install"]);
    expect(second).not.toContain("created");
    expect(JSON.parse(await readFile(configPath, "utf8")).mcp.servers["nix-super-skill"].command).toEqual([
      process.execPath,
      cli,
      "mcp",
    ]);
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
