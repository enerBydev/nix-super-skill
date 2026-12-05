// Prometheus metrics

import { Registry, Counter, Histogram, Gauge } from "@prometheus-io/client";

export const register = new Registry();

register.setDefaultLabels({ app: "nix-super-skill" });

// Collect default metrics
import { collectDefaultMetrics } from "@prometheus-io/client";
collectDefaultMetrics({ register, prefix: "nix_super_skill_" });

// Custom metrics
export const toolCallsTotal = new Counter({
  name: "nix_super_skill_tool_calls_total",
  help: "Total number of tool calls",
  labelNames: ["tool", "status"],
  registers: [register],
});

export const toolDuration = new Histogram({
  name: "nix_super_skill_tool_duration_seconds",
  help: "Tool execution duration in seconds",
  labelNames: ["tool"],
  buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30],
  registers: [register],
});

export const knowledgeQueryDuration = new Histogram({
  name: "nix_super_skill_knowledge_query_duration_seconds",
  help: "Knowledge query duration in seconds",
  labelNames: ["type"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5],
  registers: [register],
});

export const knowledgeRelevance = new Histogram({
  name: "nix_super_skill_knowledge_relevance",
  help: "Knowledge query relevance score (NDCG)",
  labelNames: ["type"],
  buckets: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0],
  registers: [register],
});

export const updaterRunsTotal = new Counter({
  name: "nix_super_skill_updater_runs_total",
  help: "Total updater runs",
  labelNames: ["updater", "status"],
  registers: [register],
});

export const dataFreshness = new Gauge({
  name: "nix_super_skill_data_freshness_hours",
  help: "Hours since last successful data update",
  labelNames: ["source"],
  registers: [register],
});

export const activeConnections = new Gauge({
  name: "nix_super_skill_active_connections",
  help: "Active MCP/HTTP connections",
  labelNames: ["protocol"],
  registers: [register],
});

export const nixStoreSize = new Gauge({
  name: "nix_super_skill_nix_store_size_bytes",
  help: "Nix store size in bytes",
  registers: [register],
});