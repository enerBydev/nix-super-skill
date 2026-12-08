import { GraphNode } from "./graph-db.js";
import { KnowledgeItem } from "./types.js";

export interface HybridRankingOptions {
  vectorWeight?: number;
  graphWeight?: number;
  rrfK?: number;
  limit?: number;
}

export interface HybridRankingResult {
  results: KnowledgeItem[];
  graphContributed: boolean;
}

const DEFAULT_RRF_K = 60;
const DEFAULT_VECTOR_WEIGHT = 1;
const DEFAULT_GRAPH_WEIGHT = 0.35;

function typeForLabel(label: string): KnowledgeItem["type"] {
  switch (label) {
    case "Package":
      return "package";
    case "Option":
      return "option";
    case "Module":
      return "module";
    case "Example":
      return "example";
    default:
      return "pattern";
  }
}

function graphNodeToItem(node: GraphNode): KnowledgeItem {
  const properties = node.properties;
  const id = typeof properties["itemId"] === "string" ? properties["itemId"] : node.id;
  const name = typeof properties["name"] === "string"
    ? properties["name"]
    : typeof properties["description"] === "string" ? properties["description"] : id;
  const source = typeof properties["file"] === "string"
    ? properties["file"]
    : typeof properties["repo_url"] === "string" ? properties["repo_url"] : node.id;

  return {
    id,
    type: typeForLabel(node.label),
    title: `${node.label}: ${name}`,
    content: typeof properties["description"] === "string" ? properties["description"] : JSON.stringify(properties),
    source,
    score: 0,
    metadata: {
      ...properties,
      graphLabel: node.label,
      graphDepth: node.depth,
    },
  };
}

export function reciprocalRankFusion(
  vectorResults: KnowledgeItem[],
  graphNodes: GraphNode[],
  options: HybridRankingOptions = {}
): HybridRankingResult {
  const rrfK = options.rrfK ?? DEFAULT_RRF_K;
  const vectorWeight = options.vectorWeight ?? DEFAULT_VECTOR_WEIGHT;
  const graphWeight = options.graphWeight ?? DEFAULT_GRAPH_WEIGHT;
  if (rrfK <= 0) throw new RangeError("rrfK must be positive");
  if (vectorWeight < 0 || graphWeight < 0) throw new RangeError("rank weights must be non-negative");

  const candidates = new Map<string, {
    score: number;
    vector?: KnowledgeItem;
    graph?: GraphNode;
    sources: Set<"vector" | "graph">;
  }>();

  const add = (id: string, score: number, source: "vector" | "graph", vector?: KnowledgeItem, graph?: GraphNode) => {
    const existing = candidates.get(id) ?? { score: 0, sources: new Set<"vector" | "graph">() };
    existing.score += score;
    existing.sources.add(source);
    if (vector) existing.vector = vector;
    if (graph) existing.graph = graph;
    candidates.set(id, existing);
  };

  vectorResults.forEach((item, index) => add(item.id, vectorWeight / (rrfK + index + 1), "vector", item));
  graphNodes.forEach((node, index) => {
    const id = typeof node.properties["itemId"] === "string" ? node.properties["itemId"] : node.id;
    add(id, graphWeight / (rrfK + index + 1), "graph", undefined, node);
  });

  const merged = [...candidates.entries()]
    .map(([id, candidate]) => {
      const base = candidate.vector ?? graphNodeToItem(candidate.graph!);
      return {
        ...base,
        id,
        score: candidate.score,
        metadata: {
          ...base.metadata,
          rankSources: [...candidate.sources].sort(),
          ...(candidate.graph ? { graphLabel: candidate.graph.label, graphDepth: candidate.graph.depth } : {}),
        },
      };
    })
    .sort((left, right) => right.score - left.score || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));

  return {
    results: options.limit ? merged.slice(0, options.limit) : merged,
    graphContributed: merged.some((item) => (item.metadata["rankSources"] as string[]).includes("graph")),
  };
}
