import { describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { successResult } from "../../../src/core/types.js";
import { createKnowledgeQueryTool } from "../../../src/skills/nix-knowledge/tools/knowledge-query.js";
import { createKnowledgeGraphTool } from "../../../src/skills/nix-knowledge/tools/knowledge-graph.js";
import { createKnowledgeExamplesTool } from "../../../src/skills/nix-knowledge/tools/knowledge-examples.js";

function fakeKnowledgeGraph() {
  return {
    query: vi.fn().mockResolvedValue(successResult({ results: [] })),
    graph: vi.fn().mockResolvedValue(successResult([])),
    findExamples: vi.fn().mockResolvedValue(successResult([])),
  };
}

describe("nix-knowledge tools", () => {
  it("forwards query options to the knowledge graph", async () => {
    const graph = fakeKnowledgeGraph();
    const params = { question: "how do I enable nginx?", type: "option", context: { language: "nix" }, limit: 3 };

    const result = await createKnowledgeQueryTool(graph as unknown as KnowledgeGraph).execute(params);

    expect(graph.query).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult({ results: [] }));
  });

  it("forwards graph traversal options", async () => {
    const graph = fakeKnowledgeGraph();
    const params = { nodeId: "services.nginx.enable", depth: 3, relations: ["CONFIGURES"] };

    const result = await createKnowledgeGraphTool(graph as unknown as KnowledgeGraph).execute(params);

    expect(graph.graph).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult([]));
  });

  it("forwards example search filters", async () => {
    const graph = fakeKnowledgeGraph();
    const params = { package: "postgresql", language: "rust", framework: "axum", limit: 2 };

    const result = await createKnowledgeExamplesTool(graph as unknown as KnowledgeGraph).execute(params);

    expect(graph.findExamples).toHaveBeenCalledWith(params);
    expect(result).toEqual(successResult([]));
  });

  it("propagates knowledge graph failures", async () => {
    const graph = fakeKnowledgeGraph();
    graph.query.mockResolvedValueOnce({ success: false, error: "graph offline" });

    expect(await createKnowledgeQueryTool(graph as unknown as KnowledgeGraph).execute({ question: "q" }))
      .toEqual({ success: false, error: "graph offline" });
  });
});

// The packaged knowledge is what a fresh install answers from, so a wrong
// statement there is served as fact. These checks pin the claims that were
// verified wrong against nixpkgs once already.
describe("packaged knowledge content", () => {
  const knowledgeRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../src/skills/nix-knowledge/knowledge");
  const postgres = readFileSync(join(knowledgeRoot, "postgresql.md"), "utf8");
  const codeBlocks = [...postgres.matchAll(/```nix\n([\s\S]*?)```/g)].map((match) => match[1]!);

  it("ships markdown documents", () => {
    expect(readdirSync(knowledgeRoot).filter((name) => name.endsWith(".md"))).toContain("postgresql.md");
  });

  it("does not assign listen_addresses without mkForce (the NixOS module defines it)", () => {
    // postgresql.nix sets listen_addresses = if enableTCPIP then "*" else
    // "localhost"; a plain assignment conflicts and fails to evaluate.
    for (const block of codeBlocks) {
      for (const match of block.matchAll(/listen_addresses\s*=\s*([^;]+);/g)) {
        expect(match[1], "listen_addresses needs lib.mkForce when overriding the module").toMatch(/mkForce/);
      }
    }
    expect(postgres).toMatch(/enableTCPIP/);
  });

  it("describes TCP on localhost as the default, not socket-only", () => {
    expect(postgres).not.toMatch(/only on local Unix sockets|listens only on local Unix/i);
    expect(postgres).toMatch(/localhost is available by default|listens on localhost/i);
  });

  it("describes pg_dumpall for the default backupAll backup", () => {
    expect(postgres).toMatch(/pg_dumpall/);
  });
});
