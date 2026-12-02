#!/usr/bin/env node

import { createOpenCodeSkill } from "./integrations/opencode/index.js";
import { GenericMCPServer } from "./integrations/generic/mcp-server.js";
import { RestAPI } from "./integrations/generic/rest-api.js";

function printUsage(): void {
  console.log(`Usage: nix-super-skill <command> [options]

Commands:
  mcp                         Start the MCP server over stdio
  rest [--port N] [--host H]  Start the REST API (defaults: port 3000, host 127.0.0.1)
  help                        Show this help

Non-loopback REST hosts require NIX_SUPER_SKILL_AUTH_TOKEN.
NIX_SUPER_SKILL_REST_ACCESS may be read-only, read-write, or admin.`);
}

function readOption(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  if (!command || command === "help" || command === "--help" || command === "-h") {
    printUsage();
    return;
  }

  if (command !== "mcp" && command !== "rest") {
    console.error(`Unknown command: ${command}`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  const skill = await createOpenCodeSkill();
  const shutdown = async (): Promise<void> => {
    await skill.shutdown();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  if (command === "mcp") {
    const server = new GenericMCPServer(skill.tools, { transport: "stdio" });
    await server.connectStdio();
    return;
  }

  const portValue = readOption(args, "--port") ?? "3000";
  const port = Number(portValue);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: ${portValue}`);
  }

  const host = readOption(args, "--host") ?? "127.0.0.1";
  const toolAccess = process.env["NIX_SUPER_SKILL_REST_ACCESS"] ?? "read-write";
  if (!["read-only", "read-write", "admin"].includes(toolAccess)) {
    throw new Error(`Invalid NIX_SUPER_SKILL_REST_ACCESS: ${toolAccess}`);
  }
  const server = new RestAPI(skill.tools, {
    port,
    host,
    authToken: process.env["NIX_SUPER_SKILL_AUTH_TOKEN"],
    healthCheck: skill.healthCheck,
    toolAccess: toolAccess as "read-only" | "read-write" | "admin",
  });
  const address = await server.start();
  console.log(`REST API listening on ${address}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
