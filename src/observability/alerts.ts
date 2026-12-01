// Alert Rules - Observability alerting rules

export interface AlertRule {
  name: string;
  condition: string;
  threshold: number;
  duration: string;
  severity: "critical" | "warning" | "info";
  message: string;
}

export const ALERT_RULES: AlertRule[] = [
  {
    name: "nix_tool_high_latency",
    condition: "histogram_quantile(0.99, rate(nix_super_skill_tool_duration_seconds_bucket[5m]))",
    threshold: 2,
    duration: "5m",
    severity: "warning",
    message: "Nix tool p99 latency exceeds 2 seconds",
  },
  {
    name: "nix_tool_error_rate",
    condition: "rate(nix_super_skill_tool_calls_total{status=\"failure\"}[5m])",
    threshold: 0.05,
    duration: "5m",
    severity: "critical",
    message: "Nix tool error rate exceeds 5%",
  },
  {
    name: "knowledge_query_low_relevance",
    condition: "avg(nix_super_skill_knowledge_relevance) < 0.5",
    threshold: 0.5,
    duration: "15m",
    severity: "warning",
    message: "Knowledge query relevance below 0.5",
  },
  {
    name: "updater_failure",
    condition: "nix_super_skill_updater_runs_total{status=\"failure\"} > 0",
    threshold: 0,
    duration: "10m",
    severity: "critical",
    message: "Auto-updater has failed",
  },
  {
    name: "data_stale",
    condition: "nix_super_skill_data_freshness_hours > 48",
    threshold: 48,
    duration: "1h",
    severity: "warning",
    message: "Data is stale (older than 48 hours)",
  },
  {
    name: "health_unhealthy",
    condition: "nix_super_skill_health_status == 0",
    threshold: 0,
    duration: "2m",
    severity: "critical",
    message: "Skill health check is unhealthy",
  },
];