// Structured JSON logger with trace correlation.
//
// stdout is reserved for protocol traffic (the MCP stdio transport writes
// JSON-RPC there), so every log line goes to stderr regardless of log level.

import pino from "pino";
import { createRequire } from "node:module";
import { randomUUID } from "crypto";

export interface LogContext {
  traceId?: string;
  spanId?: string;
  [key: string]: unknown;
}

// Log payloads are diagnostic only: cap them so a runaway child process
// (for example 10 MiB of Nix output) can never flood the log channel.
export const LOG_VALUE_MAX_LENGTH = 2048;

let logger: pino.Logger | undefined;
let stderrGuardInstalled = false;

function installStderrGuard(): void {
  if (stderrGuardInstalled) return;
  stderrGuardInstalled = true;
  // A closed stderr (EPIPE) must never crash the process.
  process.stderr.on("error", () => {});
}

function stderrDestination(): NodeJS.WritableStream {
  installStderrGuard();
  return process.stderr;
}

export function truncateForLog(value: string | undefined, maxLength: number = LOG_VALUE_MAX_LENGTH): string | undefined {
  if (value === undefined) return undefined;
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}… [truncated ${value.length - maxLength} chars]`;
}

/**
 * Builds a small, safe-to-log representation of an error. Child process
 * errors often carry full stdout/stderr buffers, so those fields are capped.
 */
export function summarizeErrorForLog(error: unknown, maxLength: number = LOG_VALUE_MAX_LENGTH): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { message: truncateForLog(String(error), maxLength) };
  }
  const summary: Record<string, unknown> = {
    name: error.name,
    message: truncateForLog(error.message, maxLength),
  };
  const extra = error as Error & { code?: unknown; stdout?: unknown; stderr?: unknown };
  if (extra.code !== undefined) summary["code"] = extra.code;
  if (typeof extra.stdout === "string") summary["stdout"] = truncateForLog(extra.stdout, maxLength);
  if (typeof extra.stderr === "string") summary["stderr"] = truncateForLog(extra.stderr, maxLength);
  return summary;
}

export function initLogger(config: { level: string; prettyPrint: boolean }): pino.Logger {
  const options: pino.LoggerOptions = {
    level: config.level,
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    base: { service: "nix-super-skill", pid: process.pid },
  };

  if (config.prettyPrint && prettyTransportAvailable()) {
    try {
      logger = pino({ ...options, transport: { target: "pino-pretty", options: { colorize: true, destination: 2 } } });
      return logger;
    } catch {
      // Fall through to the plain stderr logger below.
    }
  } else if (config.prettyPrint) {
    stderrDestination();
    process.stderr.write(
      "nix-super-skill: pino-pretty is not installed; logging JSON to stderr instead\n"
    );
  }
  logger = pino(options, stderrDestination());
  return logger;
}

// Pretty printing is cosmetic: a missing or broken pino-pretty must never
// prevent startup, so its availability is checked before pino resolves it.
function prettyTransportAvailable(): boolean {
  try {
    createRequire(import.meta.url).resolve("pino-pretty");
    return true;
  } catch {
    return false;
  }
}

export function getLogger(): pino.Logger {
  if (!logger) {
    logger = pino({ level: "info" }, stderrDestination());
  }
  return logger;
}

export function createChildLogger(context: LogContext): pino.Logger {
  return getLogger().child(context);
}

export function withTraceId<T>(fn: (traceId: string) => Promise<T>): Promise<T> {
  const traceId = randomUUID();
  return fn(traceId);
}

export function addTraceId(obj: Record<string, unknown>, traceId: string): Record<string, unknown> {
  return { ...obj, traceId };
}
