import { describe, expect, it } from "vitest";
import { ALERT_RULES } from "../../src/observability/alerts.js";
import { generateMetrics, getContentType } from "../../src/observability/metrics-endpoint.js";

describe("observability alert rules", () => {
  it("defines unique, well-formed rules", () => {
    expect(ALERT_RULES.length).toBeGreaterThan(0);
    expect(new Set(ALERT_RULES.map((rule) => rule.name)).size).toBe(ALERT_RULES.length);

    for (const rule of ALERT_RULES) {
      expect(rule.name).toMatch(/^[a-z][a-z0-9_]+$/);
      expect(rule.condition.length).toBeGreaterThan(0);
      expect(Number.isFinite(rule.threshold)).toBe(true);
      expect(rule.duration).toMatch(/^\d+[smhd]$/);
      expect(["critical", "warning", "info"]).toContain(rule.severity);
      expect(rule.message.length).toBeGreaterThan(0);
    }
  });

  it("covers latency, errors, relevance, updater, freshness, and health", () => {
    const names = ALERT_RULES.map((rule) => rule.name);
    expect(names).toEqual(expect.arrayContaining([
      "nix_tool_high_latency",
      "nix_tool_error_rate",
      "knowledge_query_low_relevance",
      "updater_failure",
      "data_stale",
      "health_unhealthy",
    ]));
    expect(ALERT_RULES.filter((rule) => rule.severity === "critical").length).toBeGreaterThan(0);
  });
});

describe("metrics endpoint", () => {
  it("renders the Prometheus registry and its content type", async () => {
    const body = await generateMetrics();
    expect(body).toContain("nix_super_skill_tool_calls_total");
    expect(body).toContain("nix_super_skill_tool_duration_seconds");
    expect(getContentType()).toMatch(/^text\/plain/);
  });
});
