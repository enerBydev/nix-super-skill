import { describe, it, expect } from "vitest";
import { register, toolCallsTotal, toolDuration } from "../../src/core/metrics.js";
import { generateMetrics } from "../../src/observability/metrics-endpoint.js";

describe("Metrics Integration", () => {
  it("should generate Prometheus metrics output", async () => {
    const metrics = await generateMetrics();
    expect(metrics).toBeDefined();
    expect(typeof metrics).toBe("string");
    expect(metrics.length).toBeGreaterThan(0);
  });

  it("should include default metrics", async () => {
    const metrics = await generateMetrics();
    expect(metrics).toContain("nix_super_skill_");
  });

  it("should record tool calls", async () => {
    toolCallsTotal.labels({ tool: "nix.eval", status: "success" }).inc();
    const metrics = await generateMetrics();
    expect(metrics).toContain("nix_super_skill_tool_calls_total");
  });

  it("should record tool duration", async () => {
    toolDuration.observe({ tool: "nix.eval" }, 0.1);
    const metrics = await generateMetrics();
    expect(metrics).toContain("nix_super_skill_tool_duration_seconds");
  });

  it("should expose content type", () => {
    const contentType = register.contentType;
    expect(contentType).toContain("text/plain");
  });
});