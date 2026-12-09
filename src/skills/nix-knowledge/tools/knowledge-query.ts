// tools.nix.knowledge.query implementation

import { Tool } from "../../../core/types.js";
import { KnowledgeGraph } from "../../../core/knowledge-graph.js";
import { KnowledgeQueryOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createKnowledgeQueryTool(knowledgeGraph: KnowledgeGraph): Tool {
  return {
    name: "nix.knowledge.query",
    description: "Semantic search over Nix knowledge graph (docs, wiki, nixpkgs, examples)",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "Natural language question about Nix/NixOS/devenv" },
        type: { type: "string", enum: ["option", "package", "module", "example", "pattern"], description: "Filter by knowledge type" },
        context: { type: "object", description: "Additional context (language, framework, etc.)" },
        limit: { type: "number", description: "Maximum results (defaults to the configured topK)" },
      },
      required: ["question"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.knowledge.query", async (_span) => {
        const options = params as unknown as KnowledgeQueryOptions;
        return knowledgeGraph.query(options);
      });
    },
  };
}