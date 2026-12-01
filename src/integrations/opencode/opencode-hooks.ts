// OpenCode Hooks - Pre/Post tool execution hooks

import { getLogger } from "../../core/logger.js";
import { toolCallsTotal, toolDuration } from "../../core/metrics.js";

const logger = getLogger();

export interface ToolHookContext {
  toolName: string;
  args: Record<string, unknown>;
  startTime: number;
}

const startTimes: Map<string, number> = new Map();

export async function preToolHook(toolName: string, args: Record<string, unknown>): Promise<void> {
  startTimes.set(toolName, Date.now());
  logger.debug({ tool: toolName, args }, "Tool execution starting");
}

export async function postToolHook(toolName: string, _args: Record<string, unknown>, result: any): Promise<void> {
  const startTime = startTimes.get(toolName) ?? Date.now();
  const duration = (Date.now() - startTime) / 1000;
  startTimes.delete(toolName);

  logger.debug({ tool: toolName, duration, success: result?.success }, "Tool execution completed");

  // Record metrics
  toolCallsTotal.labels({ tool: toolName, status: result?.success ? "success" : "failure" }).inc();
  toolDuration.observe({ tool: toolName }, duration);
}

export async function onErrorHook(toolName: string, _args: Record<string, unknown>, error: Error): Promise<void> {
  logger.error({ tool: toolName, error: error.message }, "Tool execution failed");
  toolCallsTotal.labels({ tool: toolName, status: "failure" }).inc();
  startTimes.delete(toolName);
}

// Export hook handlers for OpenCode integration
export const hooks = {
  preTool: preToolHook,
  postTool: postToolHook,
  onError: onErrorHook,
};