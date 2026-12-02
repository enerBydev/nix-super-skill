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
  generic: {},
};

const FRAMEWORK_CONFIG: Record<string, { languages: string[]; packages: string[] }> = {
  axum: { languages: ["rust"], packages: ["rustup"] },
  fastapi: { languages: ["python"], packages: ["python312Packages.fastapi", "python312Packages.uvicorn"] },
  nextjs: { languages: ["nodejs"], packages: ["nodePackages.npm"] },
  express: { languages: ["nodejs"], packages: ["nodePackages.npm"] },
  react: { languages: ["nodejs"], packages: ["nodePackages.npm"] },
  gin: { languages: ["go"], packages: ["gopls"] },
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
        framework: { type: "string", enum: Object.keys(FRAMEWORK_CONFIG), description: "Optional framework with language-specific packages" },
        services: { type: "array", items: { type: "string", enum: ["postgresql", "redis"] }, default: ["postgresql", "redis"] },
      },
      required: ["projectDir", "language"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.generate", async (_span) => {
        const options = params as { projectDir: string; language: string; framework?: string; services?: string[] };
        const language = LANGUAGE_CONFIG[options.language];
        if (!language) return errorResult(`Unsupported language: ${options.language}`);
        const framework = options.framework ? FRAMEWORK_CONFIG[options.framework] : undefined;
        if (options.framework && (!framework || !framework.languages.includes(options.language))) {
          return errorResult(`Framework ${options.framework} is not supported for ${options.language}`);
        }

        const services = options.services ?? ["postgresql", "redis"];
        const packages = new Set(services);
        if (options.language === "python") packages.add("python312Packages.poetry");
        for (const pkg of framework?.packages ?? []) packages.add(pkg);

        const projectDir = resolve(options.projectDir);
        const projectName = basename(projectDir) || "app";
        const env: Record<string, string> = {};
        if (options.framework) env["FRAMEWORK"] = options.framework;
        if (services.includes("postgresql")) {
          env["DATABASE_URL"] = `postgresql://postgres@localhost:5432/${projectName}`;
        }
        if (services.includes("redis")) env["REDIS_URL"] = "redis://localhost:6379";

        const content = stringify({
          version: 1,
          languages: { [options.language]: language },
          packages: Array.from(packages),
          services: Object.fromEntries(services.map((service) => [service, {}])),
          env,
        });
        const devenvPath = join(projectDir, "devenv.yaml");

        await mkdir(projectDir, { recursive: true });
        await writeFile(devenvPath, content);

        return {
          success: true,
          data: { path: devenvPath, content },
        };
      });
    },
  };
}
