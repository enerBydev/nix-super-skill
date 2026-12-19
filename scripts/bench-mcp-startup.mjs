#!/usr/bin/env node
// Reproducible startup benchmark for the MCP stdio server (#184).
//
// Measures the time from spawning `node dist/cli.js mcp` to receiving the
// `initialize` response - the handshake a host health check waits for - and
// reports the median of N runs. With --tools it also measures the first
// `tools/list`, which is where the lazily-built skill context is paid.
//
// Runs fully offline: the embedding model is only loaded by knowledge tool
// calls, which this benchmark never sends. Build first: npm run build.
//
// Usage:
//   node scripts/bench-mcp-startup.mjs [--runs N] [--cli PATH] [--tools] [--json]

import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function readOption(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
}

const args = process.argv.slice(2);
const runs = Number(readOption(args, "--runs", "5"));
const cli = resolve(readOption(args, "--cli", join(root, "dist", "cli.js")));
const measureTools = args.includes("--tools");
const asJson = args.includes("--json");
const timeoutMs = Number(readOption(args, "--timeout", "120000"));

if (!Number.isInteger(runs) || runs < 1) {
  console.error("--runs must be a positive integer");
  process.exit(2);
}
if (!existsSync(cli)) {
  console.error(`missing ${cli}; run npm run build first`);
  process.exit(2);
}

const dataDir = mkdtempSync(join(tmpdir(), "nss-bench-mcp-"));

/**
 * One server process: send initialize, optionally tools/list, and resolve with
 * the measured times. The process is killed as soon as the last wanted
 * response arrives; nothing here waits for a timeout.
 */
function once() {
  return new Promise((resolveRun, rejectRun) => {
    const start = performance.now();
    const child = spawn(process.execPath, [cli, "mcp"], {
      cwd: root,
      env: { ...process.env, NIX_SUPER_SKILL_DATA_DIR: dataDir, NIX_SUPER_SKILL_LOG_LEVEL: "error" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let buffer = "";
    let stderr = "";
    let initializeMs;
    let settled = false;

    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      if (error) rejectRun(error);
      else resolveRun(value);
    };
    const timer = setTimeout(() => {
      finish(undefined, new Error(`no response within ${timeoutMs} ms; stderr: ${stderr.slice(0, 2000)}`));
    }, timeoutMs);

    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("exit", (code, signal) => {
      if (!settled) finish(undefined, new Error(`server exited (code ${code}, signal ${signal}) before responding; stderr: ${stderr.slice(0, 2000)}`));
    });
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue; // stdout is protocol-only, but never trust a partial line
        }
        if (message.id === 1 && message.result) {
          if (message.result.serverInfo?.name !== "nix-super-skill") {
            finish(undefined, new Error(`unexpected serverInfo: ${JSON.stringify(message.result.serverInfo)}`));
            return;
          }
          initializeMs = performance.now() - start;
          if (!measureTools) {
            finish({ initializeMs });
            return;
          }
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
          child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
        } else if (message.id === 2 && message.result) {
          if (!Array.isArray(message.result.tools) || message.result.tools.length === 0) {
            finish(undefined, new Error("tools/list returned no tools"));
            return;
          }
          finish({ initializeMs, toolsMs: performance.now() - start, toolCount: message.result.tools.length });
        } else if (message.id === 2 && message.error) {
          finish(undefined, new Error(`tools/list failed: ${JSON.stringify(message.error)}`));
        }
      }
    });

    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bench-mcp-startup", version: "0.0.0" } },
      }) + "\n"
    );
  });
}

function summarize(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return {
    min: sorted[0],
    median: sorted[Math.floor(sorted.length / 2)],
    max: sorted[sorted.length - 1],
  };
}

try {
  const samples = [];
  for (let run = 1; run <= runs; run++) {
    const sample = await once();
    samples.push(sample);
    if (!asJson) {
      const tools = sample.toolsMs === undefined ? "" : `  tools/list ${sample.toolsMs.toFixed(0)} ms (${sample.toolCount} tools)`;
      console.log(`run ${String(run).padStart(2)}: initialize ${sample.initializeMs.toFixed(0)} ms${tools}`);
    }
  }
  const initialize = summarize(samples.map((sample) => sample.initializeMs));
  const report = {
    cli,
    runs,
    initializeMs: initialize,
    spreadMs: initialize.max - initialize.min,
    ...(measureTools
      ? { toolsMs: summarize(samples.map((sample) => sample.toolsMs)), toolCount: samples[0].toolCount }
      : {}),
  };
  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `\ninitialize: median ${initialize.median.toFixed(0)} ms (min ${initialize.min.toFixed(0)}, max ${initialize.max.toFixed(0)}, spread ${(initialize.max - initialize.min).toFixed(0)})`
    );
    if (measureTools) {
      console.log(
        `tools/list: median ${report.toolsMs.median.toFixed(0)} ms (min ${report.toolsMs.min.toFixed(0)}, max ${report.toolsMs.max.toFixed(0)}) over ${report.toolCount} tools`
      );
    }
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}
