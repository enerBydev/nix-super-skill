// tools.nix.knowledge.example implementation

import { Tool } from "../../../core/types.js";
import { KnowledgeGraph } from "../../../core/knowledge-graph.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createKnowledgeExamplesTool(knowledgeGraph: KnowledgeGraph): Tool {
  return {
    name: "nix.knowledge.example",
    description: "Find mined GitHub code examples explicitly linked to a package",
    parameters: {
      type: "object",
      properties: {
        package: { type: "string", description: "Package name to find examples for" },
        language: { type: "string", description: "Programming language filter" },
        framework: { type: "string", description: "Framework filter" },
        limit: { type: "number", default: 5, description: "Maximum examples" },
      },
      required: ["package"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.knowledge.example", async (_span) => {
        const options = params as unknown as { package: string; language?: string; framework?: string; limit?: number };
        return knowledgeGraph.findExamples(options);
      });
    },
  };
}