import { afterEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentProtocol } from "../../src/core/agent-protocol.js";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { PipelineEngine } from "../../src/core/pipeline-engine.js";
import { createNixBuildTool } from "../../src/skills/nix-core/tools/nix-build.js";
import { createNixEvalTool } from "../../src/skills/nix-core/tools/nix-eval.js";
import { createNixOptionTool } from "../../src/skills/nix-core/tools/nix-option.js";
import { createNixSearchTool } from "../../src/skills/nix-core/tools/nix-search.js";
import { createNixosOptionTool } from "../../src/skills/nix-nixos/tools/nixos-option.js";

// Executes the real tool/executor path against shell-script stand-ins on PATH:
// no network, no nix daemon, no module mocks.
const nixAvailable = spawnSync("nix-instantiate", ["--version"], { timeout: 5000 }).status === 0;
const pipelinesDir = fileURLToPath(new URL("../../src/pipelines/", import.meta.url));

function executor(): NixExecutor {
  return new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["flakes", "nix-command"],
    sandbox: true,
    maxBuildTime: 30000,
  });
}

describe("tool contracts against fake executables", () => {
  let workDir: string | undefined;

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (workDir) await rm(workDir, { recursive: true, force: true });
    workDir = undefined;
  });

  async function fakeBinDir(): Promise<string> {
    if (!workDir) {
      workDir = await mkdtemp(join(tmpdir(), "tool-contracts-"));
      await mkdir(join(workDir, "bin"));
      vi.stubEnv("PATH", `${join(workDir, "bin")}:${process.env["PATH"] ?? ""}`);
    }
    return join(workDir, "bin");
  }

  async function installBinary(name: string, body: string): Promise<string> {
    const dir = await fakeBinDir();
    await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(dir, name), 0o755);
    return dir;
  }

  it("nix.option succeeds with schema defaults when nixos-option exists", async () => {
    await installBinary("nixos-option", 'echo "The option type: boolean; default: false"');
    const protocol = new AgentProtocol([createNixOptionTool(executor())]);

    const result = await protocol.callTool("nix.option", { pattern: "services.nginx.enable" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toContain("option type");
  });

  it("nix.option rejects explicit selective-display flags", async () => {
    await installBinary("nixos-option", 'echo "details"');
    const result = await createNixOptionTool(executor()).execute({ pattern: "x", showType: true });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain("selective display flags are not supported");
  });

  it("nix.option explains how to install a missing nixos-option when the fallback cannot run either", async () => {
    // Only the empty fake bin directory is on PATH: no nixos-option and no nix.
    vi.stubEnv("PATH", await fakeBinDir());
    const result = await createNixOptionTool(executor()).execute({ pattern: "services.nginx.enable" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain("nixos-option is not installed");
      expect(result.error).toContain("Nix");
      expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true });
    }
  });

  it("nix.option falls back to nix eval when nixos-option is missing", async () => {
    await installBinary("nix", 'printf \'{"pattern":"services.nginx.enable","value":"false"}\'');
    const result = await createNixOptionTool(executor()).execute({ pattern: "services.nginx.enable" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toMatchObject({ pattern: "services.nginx.enable" });
    expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true });
  });

  it("nix.nixos.option uses the same fallback as nix.option", async () => {
    await installBinary("nix", 'printf \'{"pattern":"services.nginx.enable"}\'');
    const result = await createNixosOptionTool().execute({ pattern: "services.nginx.enable" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    expect(result.metadata).toMatchObject({ backend: "nixpkgs-eval", degraded: true });
  });

  it("nix.search rejects options/modules at the schema and executor levels", async () => {
    await installBinary("nix", 'echo "{}"');
    const protocol = new AgentProtocol([createNixSearchTool(executor())]);

    const schemaResult = await protocol.callTool("nix.search", { query: "nginx", type: "options" });
    expect(schemaResult.success).toBe(false);
    if (!schemaResult.success) expect(schemaResult.error).toContain("Invalid arguments");

    const executorResult = await executor().search({ query: "nginx", type: "options" });
    expect(executorResult.success).toBe(false);
    if (!executorResult.success) expect(executorResult.error).toContain("Unsupported search type: options");
  });

  it("nix.search packages returns limited results", async () => {
    await installBinary("nix", `printf '{"legacyPackages.x86_64-linux.hello":{"name":"hello"},"legacyPackages.x86_64-linux.foo":{"name":"foo"}}'`);
    const result = await createNixSearchTool(executor()).execute({ query: "hello", limit: 1 });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(Object.keys(result.data as object)).toEqual(["legacyPackages.x86_64-linux.hello"]);
  });

  it("nix.build printOutPaths returns store paths instead of failing JSON parsing", async () => {
    await installBinary("nix", `case "$*" in
  *--print-out-paths*) printf '/nix/store/aaa-out\\n/nix/store/bbb-out\\n' ;;
  *) printf '[{"drvPath":"/nix/store/x.drv","outputs":{"out":"/nix/store/x"}}]' ;;
esac`);
    const result = await createNixBuildTool(executor()).execute({ path: "nixpkgs#hello", printOutPaths: true });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toEqual(["/nix/store/aaa-out", "/nix/store/bbb-out"]);
  });

  it("nix.build never creates a result symlink in the server cwd", async () => {
    const dir = await installBinary("nix", `printf '%s\\n' "$@" > "$(dirname "$0")/args.txt"
printf '[]'`);
    const hadResult = existsSync(join(process.cwd(), "result"));

    const result = await createNixBuildTool(executor()).execute({ path: "nixpkgs#hello" });
    expect(result.success, result.success ? undefined : result.error).toBe(true);

    const args = (await readFile(join(dir, "args.txt"), "utf8")).trim().split("\n");
    expect(args).toContain("--no-link");
    expect(args).not.toContain("--out-link");
    if (!hadResult) expect(existsSync(join(process.cwd(), "result"))).toBe(false);
  });

  it("ci-pipeline interpolates a Nix list that nix-instantiate parses", async () => {
    const dir = await fakeBinDir();
    const exprFile = join(dir, "expression.nix");
    await writeFile(join(dir, "nix"), `#!/bin/sh
prev=""
for arg in "$@"; do
  if [ "$prev" = "--expr" ]; then printf '%s' "$arg" > "${exprFile}"; fi
  prev="$arg"
done
echo '1'
`);
    await chmod(join(dir, "nix"), 0o755);

    const engine = new PipelineEngine(pipelinesDir, [createNixEvalTool(executor())]);
    await engine.loadPipelines();
    const result = await engine.run({ pipeline: "ci-pipeline", params: { projectName: "demo", language: "rust" } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);

    const expression = await readFile(exprFile, "utf8");
    expect(expression).toContain('systems = [ "x86_64-linux" "aarch64-linux" ]');

    if (nixAvailable) {
      const parsed = spawnSync("nix-instantiate", ["--parse", "-E", expression], { encoding: "utf8", timeout: 30000 });
      expect(parsed.stderr).not.toContain("syntax error");
      expect(parsed.status).toBe(0);
    }
  });
});
