import { describe, expect, it, vi } from "vitest";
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
