// Structured JSON logger with trace correlation

import pino from "pino";
import { randomUUID } from "crypto";

export interface LogContext {
  traceId?: string;
  spanId?: string;
  [key: string]: unknown;
}

let logger: pino.Logger;

export function initLogger(config: { level: string; prettyPrint: boolean }): pino.Logger {
  const options: pino.LoggerOptions = {
    level: config.level,
    formatters: {
      level: (label) => ({ level: label }),
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    base: { service: "nix-super-skill", pid: process.pid },
  };

  if (config.prettyPrint) {
    options.transport = { target: "pino-pretty", options: { colorize: true } };
  }

  logger = pino(options);
  return logger;
}

export function getLogger(): pino.Logger {
  if (!logger) {
    logger = pino({ level: "info" });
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