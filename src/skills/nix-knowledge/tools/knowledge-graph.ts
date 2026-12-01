// tools.nix.knowledge.graph implementation

import { Tool } from "../../../core/types.js";
import { KnowledgeGraph } from "../../../core/knowledge-graph.js";
import { KnowledgeGraphOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createKnowledgeGraphTool(knowledgeGraph: KnowledgeGraph): Tool {
  return {
    name: "nix.knowledge.graph",
    description: "Traverse knowledge graph relationships (option dependencies, package deps, examples)",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Starting node ID (option name, package name, etc.)" },
        depth: { type: "number", default: 2, description: "Traversal depth" },
        relations: { type: "array", items: { type: "string" }, description: "Relation types to follow" },
      },
      required: ["nodeId"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.knowledge.graph", async (_span) => {
        const options = params as unknown as KnowledgeGraphOptions;
        return knowledgeGraph.graph(options);
      });
    },
  };
}