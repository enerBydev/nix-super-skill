import { describe, expect, it } from "vitest";
import {
  githubRepositoryUrl,
  hasFencedCode,
  isExampleContent,
  languageForPath,
  sourcePath,
} from "../../../src/mining/examples.js";

describe("mined example helpers", () => {
  it("derives the language from the file extension", () => {
    expect(languageForPath("examples/postgresql.nix")).toBe("Nix");
    expect(languageForPath("src/main.rs")).toBe("Rust");
    expect(languageForPath("README.md")).toBe("Markdown");
    expect(languageForPath("unknown.zzz")).toBeUndefined();
    expect(languageForPath(undefined)).toBeUndefined();
  });

  it("detects non-empty fenced code blocks only", () => {
    expect(hasFencedCode("prose\n```nix\n{ a = 1; }\n```\nmore prose")).toBe(true);
    expect(hasFencedCode("prose\n~~~\n```\n~~~")).toBe(true);
    expect(hasFencedCode("prose\n```nix\n```\n")).toBe(false);
    expect(hasFencedCode("plain prose without a fence")).toBe(false);
    expect(hasFencedCode("an unterminated fence\n```nix\n{ a = 1; }")).toBe(false);
  });

  it("treats code files as examples and prose only when it contains code", () => {
    expect(isExampleContent("flake.nix", "# just a comment")).toBe(true);
    expect(isExampleContent("examples/postgresql.nix", "{ services.postgresql.enable = true; }")).toBe(true);
    expect(isExampleContent("README.md", "Use PostgreSQL.")).toBe(false);
    expect(isExampleContent("README.md", "Use it:\n```nix\nservices.postgresql.enable = true;\n```")).toBe(true);
    expect(isExampleContent("notes.txt", "```\ncode\n```")).toBe(true);
    expect(isExampleContent(undefined, "no extension and no fence")).toBe(false);
  });

  it("derives repository paths from explicit provenance, identity, or URL", () => {
    expect(sourcePath({ path: "explicit/path.nix" })).toBe("explicit/path.nix");
    expect(sourcePath({ sourceIdentity: "github:o/r/docs/a.md" })).toBe("docs/a.md");
    expect(sourcePath({ sourceUrl: "https://github.com/o/r/blob/rev1/docs/a.md" })).toBe("docs/a.md");
    expect(sourcePath({ sourceUrl: "https://github.com/o/r/tree/rev1/examples" })).toBe("examples");
    expect(sourcePath({ sourceIdentity: "github:o/r", sourceUrl: "https://github.com/o/r" })).toBeUndefined();
    expect(sourcePath({ sourceUrl: "not a url" })).toBeUndefined();
  });

  it("derives the repository root URL only for GitHub sources", () => {
    expect(githubRepositoryUrl({ sourceIdentity: "github:o/r/docs/a.md" })).toBe("https://github.com/o/r");
    expect(githubRepositoryUrl({ sourceUrl: "https://github.com/o/r/blob/rev/a.md" })).toBe("https://github.com/o/r");
    expect(githubRepositoryUrl({ sourceUrl: "https://example.test/o/r/blob/rev/a.md" })).toBeUndefined();
    expect(githubRepositoryUrl({})).toBeUndefined();
  });
});
