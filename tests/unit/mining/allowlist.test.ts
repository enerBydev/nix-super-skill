import { describe, expect, it } from "vitest";
import {
  findSecretLikeContent,
  validateSourceFile,
  validateSourcePath,
  validateSourceUrl,
} from "../../../src/mining/allowlist.js";

describe("source URL validation", () => {
  it("accepts HTTPS without credentials", () => {
    expect(validateSourceUrl("https://github.com/example/repo")).toEqual([]);
  });

  it.each([
    ["http://example.com", "https"],
    ["https://user:secret@example.com", "credentials"],
    ["not a url", "not valid"],
  ])("rejects %s", (url, message) => {
    expect(validateSourceUrl(url).join(" ")).toContain(message);
  });
});

describe("source path validation", () => {
  it("accepts a nested text file", () => {
    expect(validateSourcePath("docs/sub/README.md", 100)).toEqual([]);
  });

  it.each([
    ["/etc/passwd", "unsafe"],
    ["docs/../../secret.md", "unsafe"],
    ["docs\\secret.md", "unsafe"],
    [".git/config.txt", "git internals"],
    ["scripts/install.sh", "unsupported"],
    ["binary.png", "unsupported"],
  ])("rejects %s", (path, message) => {
    expect(validateSourcePath(path, 100).join(" ")).toContain(message);
  });

  it("rejects oversized, negative, and non-integer sizes", () => {
    expect(validateSourcePath("README.md", 300 * 1024).join(" ")).toContain("exceeds");
    expect(validateSourcePath("README.md", -1).join(" ")).toContain("exceeds");
    expect(validateSourcePath("README.md", 1.5).join(" ")).toContain("exceeds");
  });
});

describe("secret-like content detection", () => {
  it("accepts ordinary documentation and code", () => {
    expect(findSecretLikeContent("services.postgresql.enable = true;")).toEqual([]);
    expect(findSecretLikeContent("Use `password = true` only for local test fixtures.")).toEqual([]);
  });

  it.each([
    ["-----BEGIN OPENSSH PRIVATE KEY-----", "private key"],
    ["AKIAABCDEFGHIJKLMNOP", "AWS access key"],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "GitHub token"],
    ["xoxb-1234567890-abcdefghij", "Slack token"],
    ["sk-abcdefghijklmnopqrstuvwx", "OpenAI-style key"],
    ['API_KEY = "abcdefghijklmnop1234"', "credential assignment"],
  ])("detects %s", (content, name) => {
    expect(findSecretLikeContent(content).join(" ")).toContain(name);
  });
});

describe("source file validation", () => {
  it("aggregates path and secret findings", () => {
    const errors = validateSourceFile({
      path: "scripts/install.sh",
      size: 10,
      content: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
    });
    expect(errors.some((error) => error.includes("unsupported"))).toBe(true);
    expect(errors.some((error) => error.includes("GitHub token"))).toBe(true);
  });
});
