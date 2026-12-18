import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, runInstallCommand } from "../../../src/cli.js";

let tempDir: string;
let home: string;
let project: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "cli-install-"));
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  vi.spyOn(process, "cwd").mockReturnValue(project);
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(tempDir, { recursive: true, force: true });
});

describe("install command", () => {
  it("is documented in help output", async () => {
    const output: string[] = [];
    vi.mocked(console.log).mockImplementation((line: unknown) => {
      output.push(String(line));
    });
    await main(["help"]);
    expect(output.join("\n")).toContain("install [options]");
  });

  it("rejects an invalid host", async () => {
    await expect(main(["install", "--host", "vim"])).rejects.toThrow("--host requires one of");
  });

  it("accepts --host gemini and writes nothing on a dry run", async () => {
    const pkg = join(tempDir, "pkg");
    await mkdir(join(pkg, ".opencode", "skills", "nix-super-skill"), { recursive: true });
    await mkdir(join(pkg, ".opencode", "skill", "nix-super-skill"), { recursive: true });
    await writeFile(join(pkg, ".opencode", "skills", "nix-super-skill", "SKILL.md"), "skill");
    await writeFile(join(pkg, ".opencode", "skill", "nix-super-skill", "USAGE.md"), "usage");
    const output: string[] = [];
    vi.mocked(console.log).mockImplementation((line: unknown) => {
      output.push(String(line));
    });

    await runInstallCommand(["--host", "gemini", "--project", "--dry-run"], {
      home,
      cwd: project,
      cliPath: join(pkg, "dist", "cli.js"),
    });

    expect(output.join("\n")).toContain("host: gemini");
    expect(output.join("\n")).toContain("dry run");
    expect(existsSync(join(home, ".gemini"))).toBe(false);
    expect(existsSync(join(project, ".gemini"))).toBe(false);
  });

  it("warns when the CLI runs from an npx cache and still plans the install", async () => {
    const npxPackage = join(tempDir, ".npm", "_npx", "abc123", "node_modules", "nix-super-skill");
    await mkdir(join(npxPackage, "dist"), { recursive: true });
    await mkdir(join(npxPackage, ".opencode", "skills", "nix-super-skill"), { recursive: true });
    await mkdir(join(npxPackage, ".opencode", "skill", "nix-super-skill"), { recursive: true });
    await writeFile(join(npxPackage, ".opencode", "skills", "nix-super-skill", "SKILL.md"), "skill");
    await writeFile(join(npxPackage, ".opencode", "skill", "nix-super-skill", "USAGE.md"), "usage");
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await runInstallCommand(["--dry-run"], {
      home,
      cwd: project,
      cliPath: join(npxPackage, "dist", "cli.js"),
    });

    const warning = error.mock.calls.map((call) => String(call[0])).join("\n");
    expect(warning).toContain("npx/bunx cache");
    expect(warning).toContain("npm install -g nix-super-skill");
  });});
