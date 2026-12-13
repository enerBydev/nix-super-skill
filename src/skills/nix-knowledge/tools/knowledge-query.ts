// tools.nix.knowledge.query implementation

import { Tool } from "../../../core/types.js";
import { KnowledgeGraph } from "../../../core/knowledge-graph.js";
import { KnowledgeBootstrap } from "../../../core/knowledge-bootstrap.js";
import { KnowledgeQueryOptions, ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export interface KnowledgeQueryToolOptions {
  /**
   * Bootstraps the packaged knowledge index on first use. It is idempotent and
   * never blocks the query: a failed bootstrap still returns the query result
   * with its degradedReason.
   */
  bootstrap?: KnowledgeBootstrap;
}

export function createKnowledgeQueryTool(
  knowledgeGraph: KnowledgeGraph,
  options: KnowledgeQueryToolOptions = {}
): Tool {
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
        if (options.bootstrap) {
          try {
            const question = typeof params["question"] === "string" ? params["question"] : "";
            await options.bootstrap.ensureForQuery(question);
          } catch {
            // KnowledgeBootstrap.ensure() already reports failures; a bootstrap
            // problem must never turn a working query into an error.
          }
        }
        const queryOptions = params as unknown as KnowledgeQueryOptions;
        return knowledgeGraph.query(queryOptions);
      });
    },
  };
}
