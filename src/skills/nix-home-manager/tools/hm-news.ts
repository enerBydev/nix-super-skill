// tools.nix.hm.news implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

export function createHmNewsTool(): Tool {
  return {
    name: "nix.hm.news",
    description: "Read Home Manager news entries",
    parameters: {
      type: "object",
      properties: {
        channel: { type: "string", default: "release-24.11", description: "Home Manager channel" },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.hm.news", async (_span) => {
        const options = params as {
          channel?: string;
        };

        const channel = options.channel ?? "release-24.11";

        try {
          const { readFile } = await import("fs/promises");
          const { join } = await import("path");

          // Read news from nixpkgs channel
          const newsPath = join(
            process.env["HOME"] ?? "",
            ".nix-profile",
            "share",
            "doc",
            "nixpkgs",
            "manual",
            "home-manager",
            "news.md"
          );

          try {
            const content = await readFile(newsPath, "utf-8");
            return successResult({
              channel,
              news: content,
              message: "Home Manager news retrieved",
            });
          } catch {
            // Fallback: return news URL
            return successResult({
              channel,
              news: `# Home Manager News\n\nVisit https://github.com/nix-community/home-manager/releases for latest news.`,
              message: "Using fallback news URL",
            });
          }
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { channel }
          );
        }
      });
    },
  };
}