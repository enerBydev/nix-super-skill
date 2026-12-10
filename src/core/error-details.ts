// Bounded, structured error details.
//
// Validation errors can carry one entry per offending property and each entry
// can embed attacker-controlled text (instance paths are built from input
// keys). Protocol error payloads are therefore capped in both item count and
// item length before they leave the process.

export const MAX_ERROR_ISSUES = 10;
export const MAX_ERROR_FIELD_LENGTH = 200;
export const MAX_ERROR_SUMMARY_LENGTH = 1024;

export interface ErrorIssue {
  path: string;
  keyword?: string;
  message: string;
}

export interface BoundedIssues {
  issues: ErrorIssue[];
  issueCount: number;
  truncated: boolean;
}

export function truncateDetail(value: string, maxLength: number = MAX_ERROR_FIELD_LENGTH): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}… [truncated ${value.length - maxLength} chars]`;
}

export function boundIssues(issues: ErrorIssue[], max: number = MAX_ERROR_ISSUES): BoundedIssues {
  const bounded = issues.slice(0, max).map((issue) => ({
    path: truncateDetail(issue.path),
    ...(issue.keyword === undefined ? {} : { keyword: truncateDetail(issue.keyword, 64) }),
    message: truncateDetail(issue.message),
  }));
  return {
    issues: bounded,
    issueCount: issues.length,
    truncated: issues.length > bounded.length,
  };
}

export function summarizeIssues(bounded: BoundedIssues): string {
  const parts = bounded.issues.map((issue) => `${issue.path} ${issue.message}`);
  if (bounded.truncated) {
    parts.push(`and ${bounded.issueCount - bounded.issues.length} more`);
  }
  return truncateDetail(parts.join("; "), MAX_ERROR_SUMMARY_LENGTH);
}

/**
 * Turns a zod-like error into bounded issues without depending on the exact
 * zod major version bundled by the MCP SDK.
 */
export function issuesFromValidationError(error: unknown): BoundedIssues {
  const raw = (error as { issues?: Array<{ path?: PropertyKey[]; message?: string; code?: string }> }).issues ?? [];
  return boundIssues(
    raw.map((issue) => ({
      path: (issue.path ?? []).map(String).join(".") || "/",
      ...(issue.code === undefined ? {} : { keyword: issue.code }),
      message: issue.message ?? "is invalid",
    }))
  );
}
