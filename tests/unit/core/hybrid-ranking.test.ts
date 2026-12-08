import { describe, expect, it } from "vitest";
import { GraphNode } from "../../../src/core/graph-db.js";
import { reciprocalRankFusion } from "../../../src/core/hybrid-ranking.js";
import { KnowledgeItem } from "../../../src/core/types.js";

function vector(id: string): KnowledgeItem {
  return { id, type: "pattern", title: id, content: id, source: "test", score: 0, metadata: {} };
}

function node(id: string, label = "Package", itemId?: string, name = id): GraphNode {
  return {
    id,
    label,
    depth: 1,
    properties: { ...(itemId ? { itemId } : {}), name, description: `description for ${name}` },
  };
}

describe("reciprocalRankFusion", () => {
  it("preserves vector order and reports no graph contribution when the graph is empty", () => {
    const result = reciprocalRankFusion([vector("a"), vector("b")], []);
    expect(result.results.map((item) => item.id)).toEqual(["a", "b"]);
    expect(result.graphContributed).toBe(false);
    expect(result.results[0]?.metadata["rankSources"]).toEqual(["vector"]);
    expect(result.results[0]!.score).toBeGreaterThan(result.results[1]!.score);
  });

  it("converts graph-only nodes into usable knowledge items", () => {
    const result = reciprocalRankFusion([], [node("Package:postgresql", "Package", "pkg-1", "postgresql")]);
    expect(result.graphContributed).toBe(true);
    expect(result.results[0]).toMatchObject({
      id: "pkg-1",
      type: "package",
      title: "Package: postgresql",
      content: "description for postgresql",
      source: "Package:postgresql",
    });
    expect(result.results[0]?.metadata["rankSources"]).toEqual(["graph"]);
    expect(result.results[0]?.metadata["graphDepth"]).toBe(1);
  });

  it("boosts an item present in both sources", () => {
    const vectorOnly = reciprocalRankFusion([vector("shared")], []);
    const fused = reciprocalRankFusion([vector("shared")], [node("Package:shared", "Package", "shared")]);
    expect(fused.results[0]?.metadata["rankSources"]).toEqual(["graph", "vector"]);
    expect(fused.results[0]!.score).toBeGreaterThan(vectorOnly.results[0]!.score);
  });

  it("honors configurable source weights", () => {
    const candidates = () => reciprocalRankFusion([vector("vector-first")], [node("Package:graph-first")]);
    expect(candidates().results.map((item) => item.id)).toEqual(["vector-first", "Package:graph-first"]);

    const graphHeavy = reciprocalRankFusion([vector("vector-first")], [node("Package:graph-first")], { graphWeight: 2 });
    expect(graphHeavy.results.map((item) => item.id)).toEqual(["Package:graph-first", "vector-first"]);
  });

  it("breaks equal scores deterministically by id", () => {
    const result = reciprocalRankFusion([vector("b")], [node("Package:a")], { graphWeight: 1 });
    expect(result.results.map((item) => item.id)).toEqual(["Package:a", "b"]);
  });

  it("applies the limit while reporting graph contribution from the full candidate set", () => {
    const result = reciprocalRankFusion([vector("a")], [node("Package:b")], { limit: 1 });
    expect(result.results.map((item) => item.id)).toEqual(["a"]);
    expect(result.graphContributed).toBe(true);
  });

  it("rejects invalid ranking parameters", () => {
    expect(() => reciprocalRankFusion([], [], { rrfK: 0 })).toThrow(RangeError);
    expect(() => reciprocalRankFusion([], [], { vectorWeight: -1 })).toThrow(RangeError);
    expect(() => reciprocalRankFusion([], [], { graphWeight: -1 })).toThrow(RangeError);
  });
});
