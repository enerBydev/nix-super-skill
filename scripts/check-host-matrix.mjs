#!/usr/bin/env node
// Deterministic host execution checks for the documented support matrix.
// No LLM calls: only CLI discovery, configuration resolution, and MCP protocol calls.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runOpenCodePluginProof } from "./lib/opencode-plugin-proof.mjs";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "dist", "cli.js");
let failures = 0;
let passes = 0;
let skips = 0;

function report(host, layer, status, detail) {
  if (status === "PASS") passes += 1;
  else if (status === "FAIL") failures += 1;
  else if (status === "SKIP") skips += 1;
  console.log(`${status.padEnd(4)} ${host} / ${layer}: ${detail}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: 60_000,
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim(),
  };
}

/**
 * Remove a temporary directory left behind by a host process. Spawned servers
 * may still be shutting down and can create files (SQLite WAL/SHM, logs) while
 * the directory is being deleted, which surfaces as ENOTEMPTY. Node's rm only
 * retries ENOTEMPTY/EBUSY/EPERM when maxRetries is set, so pass it explicitly
 * instead of failing the whole matrix on a cleanup race.
 */
async function removeDir(path) {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function commandExists(command) {
  const result = spawnSync(command, ["--version"], { stdio: "ignore", timeout: 10_000 });
  return !(result.error && result.error.code === "ENOENT");
}

function versionOf(command) {
  const result = run(command, ["--version"]);
  return result.output.split("\n")[0] || "unknown version";
}

function textOf(result) {
  return (result.content ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
}

async function checkGenericMcp() {
  const host = "generic MCP stdio";
  if (!existsSync(cli)) {
    report(host, "MCP", "FAIL", `missing ${cli}; run npm run build first`);
    return;
  }

  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import("@modelcontextprotocol/sdk/client/index.js"),
    import("@modelcontextprotocol/sdk/client/stdio.js"),
  ]);

  const dataDir = await mkdtemp(join(tmpdir(), "nss-host-check-"));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, "mcp"],
    cwd: root,
    env: { ...process.env, NIX_SUPER_SKILL_DATA_DIR: dataDir },
    stderr: "pipe",
  });
  const client = new Client({ name: "host-matrix-check", version: "1.0.0" }, { capabilities: {} });

  let connected = false;
  try {
    await client.connect(transport);
    connected = true;
    report(host, "MCP", "PASS", "initialize handshake over stdio");
  } catch (error) {
    report(host, "MCP", "FAIL", error instanceof Error ? error.message : String(error));
  }

  if (connected) {
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name);
      for (const required of ["nix.eval", "nix.devenv.generate", "nix.pipeline.list"]) {
        if (!names.includes(required)) throw new Error(`tools/list is missing ${required}`);
      }
      report(host, "tools", "PASS", `${names.length} tools listed, including nix.eval, nix.devenv.generate, nix.pipeline.list`);

      if (commandExists("nix")) {
        const evaluated = await client.callTool({ name: "nix.eval", arguments: { expression: "1 + 1" } });
        const text = textOf(evaluated);
        if (text === "2") report(host, "tools", "PASS", 'nix.eval("1 + 1") returned 2');
        else report(host, "tools", "FAIL", `nix.eval("1 + 1") returned ${JSON.stringify(text)}`);
      } else {
        report(host, "tools", "SKIP", "nix binary not found; nix.eval not exercised");
      }

      const projectDir = await mkdtemp(join(tmpdir(), "nss-host-devenv-"));
      try {
        const generated = await client.callTool({
          name: "nix.devenv.generate",
          arguments: { projectDir, language: "rust" },
        });
        if (generated.isError) throw new Error(`nix.devenv.generate failed: ${textOf(generated)}`);
        // devenv 2.x reads only `packages` from YAML; languages, services and
        // env are Nix options written to devenv.nix. Assert each artifact where
        // the generator actually puts its content.
        const yamlArtifact = await readFile(join(projectDir, "devenv.yaml"), "utf8");
        const nixArtifact = await readFile(join(projectDir, "devenv.nix"), "utf8");
        if (!yamlArtifact.includes("version: 1")) {
          throw new Error(`generated devenv.yaml is missing the version marker: ${JSON.stringify(yamlArtifact)}`);
        }
        if (!nixArtifact.includes("languages.rust.enable = true")) {
          throw new Error("generated devenv.nix is missing the rust language option");
        }
        report(host, "tools", "PASS", "nix.devenv.generate wrote devenv.yaml and devenv.nix and both artifacts were read back");
      } catch (error) {
        report(host, "tools", "FAIL", error instanceof Error ? error.message : String(error));
      } finally {
        await removeDir(projectDir);
      }

      const pipelines = await client.callTool({ name: "nix.pipeline.list", arguments: {} });
      const parsed = JSON.parse(textOf(pipelines));
      const pipelineNames = parsed.pipelines ?? [];
      if (pipelineNames.length === 7) report(host, "tools", "PASS", `nix.pipeline.list returned 7 pipelines: ${pipelineNames.join(", ")}`);
      else report(host, "tools", "FAIL", `nix.pipeline.list returned ${pipelineNames.length} pipelines`);
    } catch (error) {
      report(host, "tools", "FAIL", error instanceof Error ? error.message : String(error));
    }

    try {
      const prompts = await client.listPrompts();
      const promptNames = prompts.prompts.map((prompt) => prompt.name);
      for (const required of ["nix-workflow", "nix-knowledge"]) {
        if (!promptNames.includes(required)) throw new Error(`prompts/list is missing ${required}`);
      }
      const rendered = await client.getPrompt({ name: "nix-workflow", arguments: { task: "check the flake" } });
      if (!JSON.stringify(rendered.messages).includes("check the flake")) {
        throw new Error("prompts/get nix-workflow did not include the task argument");
      }
      report(host, "prompts", "PASS", `${promptNames.length} prompts listed and nix-workflow rendered the task`);

      const resources = await client.listResources();
      const resourceUris = resources.resources.map((resource) => resource.uri);
      for (const required of ["skill://nix-super-skill/SKILL.md", "skill://nix-super-skill/USAGE.md"]) {
        if (!resourceUris.includes(required)) throw new Error(`resources/list is missing ${required}`);
      }
      const usage = await client.readResource({ uri: "skill://nix-super-skill/USAGE.md" });
      if (!usage.contents[0]?.text.includes("Agent Usage Contract")) {
        throw new Error("resources/read USAGE.md did not return the usage contract");
      }
      report(host, "resources", "PASS", `${resourceUris.length} resources listed and USAGE.md read`);
    } catch (error) {
      report(host, "prompts/resources", "FAIL", error instanceof Error ? error.message : String(error));
    } finally {
      await client.close().catch(() => {});
      await removeDir(dataDir);
    }
  } else {
    await removeDir(dataDir);
  }
}

async function checkOpenCode() {
  const host = "OpenCode";
  if (!commandExists("opencode")) {
    report(host, "discovery", "SKIP", "opencode CLI not installed");
    return;
  }
  const version = versionOf("opencode");
  // The deterministic activation proof is shared with
  // scripts/check-opencode-plugin.mjs and the vitest host test; it reports
  // through this matrix formatter. Non-strict on purpose: like the other host
  // checks, the matrix skips a host CLI or build output that is absent
  // locally. The CI job runs the standalone script in strict mode instead.
  await runOpenCodePluginProof({ root, report });
  const projectDir = await mkdtemp(join(tmpdir(), "nss-opencode-"));
  try {
    await writeFile(
      join(projectDir, "opencode.json"),
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            "nix-super-skill": {
              type: "local",
              command: [process.execPath, cli, "mcp"],
              enabled: true,
            },
          },
        },
        null,
        2
      )
    );
    const config = run("opencode", ["debug", "config"], { cwd: projectDir });
    if (config.status !== 0) {
      report(host, "discovery", "FAIL", `opencode debug config exited ${config.status}: ${config.output.slice(0, 200)}`);
      return;
    }
    let resolved = false;
    try {
      const sources = JSON.parse(config.stdout);
      resolved = sources.some(
        (source) => source?.info?.mcp?.servers?.["nix-super-skill"]?.command?.includes(cli)
      );
    } catch {
      resolved = false;
    }
    if (resolved) report(host, "discovery", "PASS", `opencode debug config resolved the project MCP server (${version})`);
    else report(host, "discovery", "FAIL", "opencode debug config did not contain the project MCP server");

    // `opencode mcp list` is recorded as information because it has disagreed with
    // `debug config` across runs and modes (connected, pending, failed, not listed).
    const listed = run("opencode", ["mcp", "list"], { cwd: projectDir, timeout: 30_000 });
    const line = listed.stdout.split("\n").find((entry) => entry.includes("nix-super-skill"));
    report(host, "MCP status", "INFO", `opencode mcp list: ${line?.trim() || "server not listed"} (non-authoritative)`);
  } finally {
    await removeDir(projectDir);
  }
}

// Drives the Codex app-server JSON-RPC protocol (newline-delimited JSON over
// stdio) to connect to the configured MCP server and call its tools. This is
// Codex's own client path, not a model turn, so it needs no LLM.
async function checkCodexAppServer(codexHome) {
  const host = "Codex";
  const child = spawn("codex", ["app-server"], {
    env: { ...process.env, CODEX_HOME: codexHome },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = "";
  let stderr = "";
  let nextId = 1;
  const pending = new Map();
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdin.on("error", () => {});
  child.on("error", () => {});

  const lines = (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const entry = message.id !== undefined ? pending.get(message.id) : undefined;
      if (!entry) continue;
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    }
  };
  child.stdout.on("data", (chunk) => lines(chunk.toString()));

  const request = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  const notify = (method, params) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  };

  let timeout;
  try {
    await Promise.race([
      (async () => {
        await request("initialize", {
          clientInfo: { name: "nix-super-skill-host-check", version: "1.0.0" },
          capabilities: {},
        });
        notify("initialized", {});
        const thread = await request("thread/start", { cwd: root, approvalPolicy: "never", ephemeral: true });
        const threadId = thread.thread.id;
        const status = await request("mcpServerStatus/list", { detail: "full", serverName: "nix-super-skill", threadId });
        const server = (status.data ?? []).find((entry) => entry.name === "nix-super-skill");
        if (!server || server.runtimeStatus !== "connected") {
          throw new Error(`MCP server status was ${JSON.stringify(server?.runtimeStatus ?? "missing")}, expected connected`);
        }
        const toolNames = Object.keys(server.tools ?? {});
        for (const required of ["nix.eval", "nix.devenv.generate", "nix.pipeline.list"]) {
          if (!toolNames.includes(required)) throw new Error(`tools/list is missing ${required}`);
        }
        report(host, "MCP", "PASS", `codex app-server connected and listed ${toolNames.length} tools`);

        try {
          const text = (result) =>
            (result.content ?? []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
          const pipelines = JSON.parse(
            text(
              await request("mcpServer/tool/call", {
                server: "nix-super-skill",
                threadId,
                tool: "nix.pipeline.list",
                arguments: {},
              })
            )
          ).pipelines ?? [];
          if (pipelines.length === 7) report(host, "tools", "PASS", "mcpServer/tool/call nix.pipeline.list returned 7 pipelines");
          else report(host, "tools", "FAIL", `mcpServer/tool/call nix.pipeline.list returned ${pipelines.length} pipelines`);

          if (commandExists("nix")) {
            const evaluated = text(
              await request("mcpServer/tool/call", {
                server: "nix-super-skill",
                threadId,
                tool: "nix.eval",
                arguments: { expression: "1 + 1" },
              })
            );
            if (evaluated === "2") report(host, "tools", "PASS", 'mcpServer/tool/call nix.eval("1 + 1") returned 2');
            else report(host, "tools", "FAIL", `mcpServer/tool/call nix.eval("1 + 1") returned ${JSON.stringify(evaluated)}`);
          } else {
            report(host, "tools", "SKIP", "nix binary not found; nix.eval not exercised through Codex");
          }
        } catch (error) {
          report(host, "tools", "FAIL", error instanceof Error ? error.message : String(error));
        }
      })(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("codex app-server timed out")), 90_000);
      }),
    ]);
  } catch (error) {
    report(host, "MCP", "FAIL", `${error instanceof Error ? error.message : String(error)}${stderr ? `; stderr: ${stderr.trim().slice(0, 300)}` : ""}`);
  } finally {
    clearTimeout(timeout);
    child.kill();
  }
}

async function checkCodex() {
  const host = "Codex";
  if (!commandExists("codex")) {
    report(host, "discovery", "SKIP", "codex CLI not installed");
    return;
  }
  const version = versionOf("codex");
  const codexHome = await mkdtemp(join(tmpdir(), "nss-codex-"));
  try {
    const env = { ...process.env, CODEX_HOME: codexHome };
    const added = run("codex", ["mcp", "add", "nix-super-skill", "--", process.execPath, cli, "mcp"], { env });
    if (added.status !== 0) {
      report(host, "discovery", "FAIL", `codex mcp add exited ${added.status}: ${added.output.slice(0, 200)}`);
      return;
    }
    const listed = run("codex", ["mcp", "list", "--json"], { env });
    let server;
    try {
      server = JSON.parse(listed.stdout).find((entry) => entry.name === "nix-super-skill");
    } catch {
      server = undefined;
    }
    if (server?.enabled && server.transport?.type === "stdio" && server.transport.command === process.execPath) {
      report(host, "discovery", "PASS", `codex mcp list discovered the stdio server (${version})`);
    } else {
      report(host, "discovery", "FAIL", "codex mcp list did not return the configured stdio server");
      return;
    }
    await checkCodexAppServer(codexHome);
  } finally {
    await removeDir(codexHome);
  }
}

async function checkClaudeCode() {
  const host = "Claude Code";
  if (!commandExists("claude")) {
    report(host, "discovery", "SKIP", "claude CLI not installed");
    return;
  }
  const version = versionOf("claude");
  const base = await mkdtemp(join(tmpdir(), "nss-claude-"));
  const home = join(base, "home");
  const projectDir = join(base, "project");
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude") };
  try {
    await mkdir(home, { recursive: true });
    await mkdir(projectDir, { recursive: true });
    const added = run("claude", ["mcp", "add", "--scope", "project", "nix-super-skill", "--", process.execPath, cli, "mcp"], {
      cwd: projectDir,
      env,
    });
    if (added.status !== 0) {
      report(host, "discovery", "FAIL", `claude mcp add exited ${added.status}: ${added.output.slice(0, 200)}`);
      return;
    }
    let registered = false;
    try {
      const projectConfig = JSON.parse(await readFile(join(projectDir, ".mcp.json"), "utf8"));
      registered = projectConfig?.mcpServers?.["nix-super-skill"]?.command === process.execPath;
    } catch {
      registered = false;
    }
    if (!registered) {
      report(host, "discovery", "FAIL", "project .mcp.json does not contain the registered stdio server");
      return;
    }
    report(host, "discovery", "PASS", `project .mcp.json registered the stdio server (${version})`);

    const listed = run("claude", ["mcp", "list"], { cwd: projectDir, env, timeout: 30_000 });
    const line = listed.stdout.split("\n").find((entry) => entry.includes("nix-super-skill"));
    report(host, "MCP", "INFO", `claude mcp list: ${line?.trim() || "server not listed"} (health check needs a trusted directory)`);
  } finally {
    await removeDir(base);
  }
}

function checkGemini() {
  const host = "Gemini";
  // The installer generates Gemini's documented configuration, but the CLI is
  // not necessarily installed and this check has no verified non-LLM command,
  // so Gemini is never reported as PASS.
  if (!commandExists("gemini")) {
    report(host, "all layers", "SKIP", "gemini CLI not installed; Gemini install support is generated, not tested");
    return;
  }
  report(
    host,
    "all layers",
    "SKIP",
    `gemini CLI found (${versionOf("gemini")}) but this check has no verified, non-LLM command; install support is generated, not tested`
  );
}

console.log("nix-super-skill host execution checks (no LLM calls)");
console.log(`Repository: ${root}`);
console.log(`Host CLIs: opencode=${commandExists("opencode") ? "yes" : "no"}, claude=${commandExists("claude") ? "yes" : "no"}, codex=${commandExists("codex") ? "yes" : "no"}, gemini=${commandExists("gemini") ? "yes" : "no"}`);
console.log("");

await checkGenericMcp();
await checkOpenCode();
await checkCodex();
await checkClaudeCode();
checkGemini();

console.log("");
console.log(`Summary: ${passes} passed, ${failures} failed, ${skips} skipped`);
console.log("See docs/public/host-support.md for the full layer matrix.");
process.exitCode = failures > 0 ? 1 : 0;
