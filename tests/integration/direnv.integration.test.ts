import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentProtocol } from "../../src/core/agent-protocol.js";
import { createDirenvGenerateTool, createDirenvStatusTool } from "../../src/skills/nix-devenv/tools/index.js";

// End-to-end through the MCP tool layer with a fake direnv executable: schema
// validation, real file writes, and status parsing, without a real direnv.
describe("direnv tools over the MCP protocol", () => {
  let root: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (root) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("generates, writes and reports .envrc through protocol.callTool", async () => {
    root = await mkdtemp(join(tmpdir(), "direnv-integration-"));
    const projectDir = join(root, "project");
    const binDir = join(root, "bin");
    await mkdir(binDir);
    await writeFile(join(binDir, "direnv"), `#!/bin/sh
case "$1" in
  version) echo "2.34.0" ;;
  status)
    if [ "$2" = "--json" ]; then
      printf '{"state":{"foundRC":{"allowed":false}}}\\n'
    else
      echo "Found RC allowed false"
    fi ;;
esac
`);
    await chmod(join(binDir, "direnv"), 0o755);
    vi.stubEnv("PATH", `${binDir}:/usr/bin:/bin`);

    const protocol = new AgentProtocol([createDirenvGenerateTool(), createDirenvStatusTool()]);

    const generated = await protocol.callTool("nix.direnv.generate", { projectDir, write: true });
    expect(generated.success, generated.success ? undefined : generated.error).toBe(true);
    expect(await readFile(join(projectDir, ".envrc"), "utf8")).toBe("use flake\n");

    const status = await protocol.callTool("nix.direnv.status", { projectDir });
    expect(status.success).toBe(true);
    if (status.success) {
      expect(status.data).toMatchObject({
        installed: true,
        version: "2.34.0",
        envrcExists: true,
        allowed: false,
      });
    }

    const invalid = await protocol.callTool("nix.direnv.generate", { projectDir, mode: "invalid" });
    expect(invalid.success).toBe(false);
  });
});