import { describe, expect, it } from "vitest";
import {
  LOG_VALUE_MAX_LENGTH,
  summarizeErrorForLog,
  truncateForLog,
} from "../../../src/core/logger.js";

describe("log truncation", () => {
  it("keeps short values intact", () => {
    expect(truncateForLog("short")).toBe("short");
    expect(truncateForLog(undefined)).toBeUndefined();
  });

  it("caps long values and reports how much was dropped", () => {
    const value = "a".repeat(10_000);
    const truncated = truncateForLog(value)!;
    expect(truncated.length).toBeLessThan(value.length);
    expect(truncated.startsWith("a".repeat(LOG_VALUE_MAX_LENGTH))).toBe(true);
    expect(truncated).toContain(`truncated ${value.length - LOG_VALUE_MAX_LENGTH} chars`);
  });

  it("summarizes an error without its multi-megabyte stdout", () => {
    const error = Object.assign(new Error("nix search failed"), {
      code: "OUTPUT_LIMIT",
      stdout: "s".repeat(10 * 1024 * 1024),
      stderr: "e".repeat(1024 * 1024),
    });
    const summary = summarizeErrorForLog(error);
    expect(summary["message"]).toBe("nix search failed");
    expect(summary["code"]).toBe("OUTPUT_LIMIT");
    expect(String(summary["stdout"]).length).toBeLessThan(LOG_VALUE_MAX_LENGTH + 100);
    expect(String(summary["stderr"]).length).toBeLessThan(LOG_VALUE_MAX_LENGTH + 100);
  });
});
