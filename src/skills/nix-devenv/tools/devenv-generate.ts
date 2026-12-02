// tools.nix.devenv.generate implementation

import { writeFile, mkdir } from "fs/promises";
import { basename, join, resolve } from "path";
import { stringify } from "yaml";
import { Tool, ToolResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

const LANGUAGE_CONFIG: Record<string, Record<string, string>> = {
  rust: { version: "stable" },
  python: { version: "3.12" },
  nodejs: { version: "20" },
  go: { version: "1.22" },
};

export function createDevenvGenerateTool(): Tool {
  return {
    name: "nix.devenv.generate",
    description: "Generate a devenv.yaml configuration from specification",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory" },
        language: { type: "string", enum: Object.keys(LANGUAGE_CONFIG) },
        services: { type: "array", items: { type: "string", enum: ["postgresql", "redis"] }, default: ["postgresql", "redis"] },
      },
      required: ["projectDir", "language"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.generate", async (_span) => {
        const options = params as { projectDir: string; language: string; framework?: string; services?: string[] };
        if (options.framework) {
          return errorResult("framework-specific devenv generation is not implemented");
        }
        const language = LANGUAGE_CONFIG[options.language];
        if (!language) return errorResult(`Unsupported language: ${options.language}`);

        const services = options.services ?? ["postgresql", "redis"];
        const packages = [...services];
        if (options.language === "python") packages.push("python312Packages.poetry");

        const projectName = basename(resolve(options.projectDir)) || "app";
        const env: Record<string, string> = {};
        if (services.includes("postgresql")) {
          env["DATABASE_URL"] = `postgresql://postgres@localhost:5432/${projectName}`;
        }
        if (services.includes("redis")) env["REDIS_URL"] = "redis://localhost:6379";

        const content = stringify({
          version: 1,
          languages: { [options.language]: language },
          packages,
          services: Object.fromEntries(services.map((service) => [service, {}])),
          env,
        });
        const devenvPath = join(options.projectDir, "devenv.yaml");

        await mkdir(options.projectDir, { recursive: true });
        await writeFile(devenvPath, content);

        return {
          success: true,
          data: { path: devenvPath, content },
        };
      });
    },
  };
}
