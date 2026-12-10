import { describe, expect, it } from "vitest";
import {
  MAX_ERROR_FIELD_LENGTH,
  MAX_ERROR_ISSUES,
  boundIssues,
  issuesFromValidationError,
  summarizeIssues,
  truncateDetail,
} from "../../../src/core/error-details.js";

describe("bounded error details", () => {
  it("caps the number of issues and reports how many were dropped", () => {
    const issues = Array.from({ length: 50 }, (_, index) => ({
      path: `/field${index}`,
      keyword: "type",
      message: "must be string",
    }));
    const bounded = boundIssues(issues);
    expect(bounded.issues).toHaveLength(MAX_ERROR_ISSUES);
    expect(bounded.issueCount).toBe(50);
    expect(bounded.truncated).toBe(true);
    expect(summarizeIssues(bounded)).toContain("and 40 more");
  });

  it("caps each field so attacker-controlled paths cannot grow the payload", () => {
    const longPath = `/${"x".repeat(10_000)}`;
    const bounded = boundIssues([{ path: longPath, message: "m" }]);
    expect(bounded.issues[0]?.path.length).toBeLessThanOrEqual(MAX_ERROR_FIELD_LENGTH + 40);
    expect(bounded.issues[0]?.path).toContain("[truncated");
    expect(bounded.truncated).toBe(false);
  });

  it("truncates detail strings with an explicit marker", () => {
    expect(truncateDetail("short", 10)).toBe("short");
    expect(truncateDetail("abcdefghijkl", 10)).toBe("abcdefghij… [truncated 2 chars]");
  });

  it("extracts bounded issues from a zod-style error without importing zod", () => {
    const error = {
      issues: [
        { path: ["params", "name"], code: "invalid_type", message: "expected string" },
        { path: [], code: "custom", message: "bad" },
      ],
    };
    const bounded = issuesFromValidationError(error);
    expect(bounded.issues).toEqual([
      { path: "params.name", keyword: "invalid_type", message: "expected string" },
      { path: "/", keyword: "custom", message: "bad" },
    ]);
  });
});
