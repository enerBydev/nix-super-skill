import { describe, it, expect } from "vitest";
import { 
  createToolResult, 
  successResult, 
  errorResult,
  NixEvalOptions,
  NixBuildOptions,
  KnowledgeQueryOptions,
} from "nix-super-skill";

describe("Type helpers", () => {
  describe("createToolResult", () => {
    it("should create success result", () => {
      const result = createToolResult(true, "data", undefined, { meta: "value" });
      expect(result.success).toBe(true);
      expect(result.data).toBe("data");
      expect(result.metadata).toEqual({ meta: "value" });
    });

    it("should create error result", () => {
      const result = createToolResult(false, undefined, "error message");
      expect(result.success).toBe(false);
      expect(result.error).toBe("error message");
    });
  });

  describe("successResult", () => {
    it("should create success result with data", () => {
      const result = successResult({ key: "value" });
      expect(result.success).toBe(true);
      expect(result.data).toEqual({ key: "value" });
    });
  });

  describe("errorResult", () => {
    it("should create error result", () => {
      const result = errorResult("test error");
      expect(result.success).toBe(false);
      expect(result.error).toBe("test error");
    });
  });

  describe("Type guards", () => {
    it("should accept valid NixEvalOptions", () => {
      const options: NixEvalOptions = {
        expression: "1 + 1",
        file: "/path/to/file.nix",
        args: { arg1: "value1" },
        strict: true,
        json: true,
      };
      expect(options.expression).toBe("1 + 1");
    });

    it("should accept valid NixBuildOptions", () => {
      const options: NixBuildOptions = {
        path: "./flake.nix",
        outputs: ["out"],
        noLink: false,
        printOutPaths: true,
      };
      expect(options.path).toBe("./flake.nix");
    });

    it("should accept valid KnowledgeQueryOptions", () => {
      const options: KnowledgeQueryOptions = {
        question: "How to configure PostgreSQL?",
        type: "option",
        context: { language: "nix" },
        limit: 10,
      };
      expect(options.question).toBe("How to configure PostgreSQL?");
    });
  });
});