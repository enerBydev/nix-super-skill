import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";

const root = resolve(import.meta.dirname, "..");
const tempDir = await mkdtemp(join(tmpdir(), "nix-super-skill-package-"));

try {
  const packOutput = execFileSync("npm", ["pack", "--json", "--pack-destination", tempDir], {
    cwd: root,
    encoding: "utf8",
  });
  const packResult = JSON.parse(packOutput);
  const pack = Array.isArray(packResult) ? packResult[0] : Object.values(packResult)[0];
  if (!pack) throw new Error("Unable to read npm pack metadata");
  const packedPaths = pack.files.map((file) => file.path);

  for (const required of [
    "dist/index.js", "dist/cli.js", "dist/index.d.ts", "dist/pipelines/new-project.yaml",
    "dist/skills/nix-flakes/templates/rust-app/flake.nix",
  ]) {
    if (!packedPaths.includes(required)) throw new Error(`Missing packed file: ${required}`);
  }
  // The packaged knowledge bootstrap indexes these documents on first use.
  if (!packedPaths.some((path) => path.startsWith("dist/knowledge/"))) {
    throw new Error("Missing packed knowledge documents (dist/knowledge/)");
  }
  // Hosts that exec the bin target directly (npx) need the executable bit to
  // survive packing; tsc emits 644 and the build restores it.
  const cliEntry = pack.files.find((file) => file.path === "dist/cli.js");
  if (process.platform !== "win32" && ((cliEntry?.mode ?? 0) & 0o111) !== 0o111) {
    throw new Error(
      `dist/cli.js is not executable in the packed tarball (mode ${(cliEntry?.mode ?? 0).toString(8)})`
    );
  }
  // scripts/ holds development-only checks (host matrix, repository policies);
  // every script lives under dist/ when the runtime needs it, so a shipped
  // scripts/ entry means test tooling leaked into the package.
  for (const forbidden of ["coverage/", "dist/esm/", "tests/", "src/", "scripts/"]) {
    if (packedPaths.some((path) => path.startsWith(forbidden))) {
      throw new Error(`Unexpected development content in package: ${forbidden}`);
    }
  }

  const tarball = join(tempDir, pack.filename);
  const consumer = join(tempDir, "consumer");
  await mkdir(consumer);
  await writeFile(join(consumer, "package.json"), JSON.stringify({ private: true, type: "module" }), { flag: "wx" });
  execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball], {
    cwd: consumer,
    stdio: "inherit",
  });

  const consumerLock = JSON.parse(await readFile(join(consumer, "package-lock.json"), "utf8"));
  const deprecatedPackages = Object.entries(consumerLock.packages ?? {})
    .filter(([, metadata]) => Boolean(metadata.deprecated))
    .map(([packagePath]) => packagePath.replace(/^node_modules\//, ""));
  if (deprecatedPackages.length > 0) {
    throw new Error(`Deprecated dependencies in packaged consumer: ${deprecatedPackages.join(", ")}`);
  }

  execFileSync("node", ["--input-type=module", "-e", `
    const root = await import("nix-super-skill");
    const opencode = await import("nix-super-skill/opencode");
    const mcp = await import("nix-super-skill/mcp");
    const rest = await import("nix-super-skill/rest");
    if (typeof root.NixExecutor !== "function") throw new Error("Root export failed");
    if (typeof root.shutdown !== "function") throw new Error("OpenCode shutdown export failed");
    if (typeof opencode.createOpenCodeTools !== "function") throw new Error("OpenCode export failed");
    if (typeof mcp.GenericMCPServer !== "function") throw new Error("MCP export failed");
    if (typeof rest.RestAPI !== "function") throw new Error("REST export failed");
    const pipelines = new root.PipelineEngine(undefined, []);
    await pipelines.loadPipelines();
    if (pipelines.listPipelines().length !== 7) throw new Error("Packaged YAML pipelines failed to load");
    const server = new rest.RestAPI([], { port: 0, host: "127.0.0.1" });
    await server.start();
    await server.stop();

    // The MCP prompts and resources resolve the packaged skill documents
    // relative to the installed module, so exercise them from the tarball.
    const { GenericMCPServer } = await import("nix-super-skill/mcp");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const mcpServer = new GenericMCPServer([], { transport: "stdio" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcpServer.connect(serverTransport);
    const client = new Client({ name: "package-smoke", version: "1.0.0" }, { capabilities: {} });
    await client.connect(clientTransport);
    const prompts = await client.listPrompts();
    if (!prompts.prompts.some((prompt) => prompt.name === "nix-workflow")) {
      throw new Error("Packaged MCP prompt nix-workflow is missing");
    }
    const resources = await client.listResources();
    for (const uri of ["skill://nix-super-skill/SKILL.md", "skill://nix-super-skill/USAGE.md"]) {
      if (!resources.resources.some((resource) => resource.uri === uri)) throw new Error("Packaged MCP resource is missing: " + uri);
    }
    const skill = await client.readResource({ uri: "skill://nix-super-skill/SKILL.md" });
    if (!skill.contents[0]?.text.includes("# Nix Super Skill")) throw new Error("Packaged SKILL.md resource is unreadable");
    await client.close();
  `], { cwd: consumer, stdio: "inherit" });

  const help = execFileSync(join(consumer, "node_modules", ".bin", "nix-super-skill"), ["--help"], {
    cwd: consumer,
    encoding: "utf8",
  });
  if (!help.includes("mcp") || !help.includes("rest")) throw new Error("CLI help is incomplete");

  const installedRoot = join(consumer, "node_modules", "nix-super-skill");
  const packagedTemplate = await readFile(join(installedRoot, "dist", "skills", "nix-flakes", "templates", "rust-app", "flake.nix"), "utf8");
  if (!packagedTemplate.includes("description")) throw new Error("Packaged flake templates are missing from the tarball");
  const skillManifest = await readFile(join(installedRoot, ".opencode", "skill", "nix-super-skill", "skill.yaml"), "utf8");
  for (const match of skillManifest.matchAll(/"(dist\/[^"#]+)#/g)) {
    await readFile(join(installedRoot, match[1]));
  }

  // OpenCode V2 only discovers skills from skills/<id>/SKILL.md, so the
  // installed package must ship that file with its frontmatter intact.
  const skillMarkdown = await readFile(join(installedRoot, ".opencode", "skills", "nix-super-skill", "SKILL.md"), "utf8");
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(skillMarkdown);
  if (!frontmatter) throw new Error("Packaged SKILL.md is missing YAML frontmatter");
  const metadata = YAML.parse(frontmatter[1]);
  if (metadata?.name !== "nix-super-skill") throw new Error("Packaged SKILL.md frontmatter name is invalid");
  if (!String(metadata?.description ?? "").trim()) throw new Error("Packaged SKILL.md frontmatter description is empty");

  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  if (manifest.bin["nix-super-skill"] !== "./dist/cli.js") throw new Error("CLI bin mapping is invalid");
  console.log(`Package smoke test passed (${pack.filename}, ${packedPaths.length} files)`);
} finally {
  await rm(tempDir, { recursive: true, force: true });
}
