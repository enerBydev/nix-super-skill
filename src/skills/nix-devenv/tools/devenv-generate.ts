// tools.nix.devenv.generate implementation

import { Tool } from "../../../core/types.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";

const DEVENV_TEMPLATES: Record<string, (opts: { projectDir: string; language: string; framework?: string; services?: string[] }) => string> = {
  rust: (opts) => `# devenv.yaml for Rust project
version: 1
languages:
  rust:
    version: stable
packages:
  - postgresql
  - redis
services:
  postgresql: {}
  redis: {}
env:
  DATABASE_URL: postgresql://postgres@localhost:5432/${opts.projectDir?.split("/").pop() || "app"}
  REDIS_URL: redis://localhost:6379
`,

  python: (opts) => `# devenv.yaml for Python project
version: 1
languages:
  python:
    version: "3.12"
packages:
  - postgresql
  - redis
  - python312Packages.poetry
services:
  postgresql: {}
  redis: {}
env:
  DATABASE_URL: postgresql://postgres@localhost:5432/${opts.projectDir?.split("/").pop() || "app"}
  REDIS_URL: redis://localhost:6379
`,

  nodejs: (opts) => `# devenv.yaml for Node.js project
version: 1
languages:
  nodejs:
    version: "20"
packages:
  - postgresql
  - redis
services:
  postgresql: {}
  redis: {}
env:
  DATABASE_URL: postgresql://postgres@localhost:5432/${opts.projectDir?.split("/").pop() || "app"}
  REDIS_URL: redis://localhost:6379
`,

  go: (opts) => `# devenv.yaml for Go project
version: 1
languages:
  go:
    version: "1.22"
packages:
  - postgresql
  - redis
services:
  postgresql: {}
  redis: {}
env:
  DATABASE_URL: postgresql://postgres@localhost:5432/${opts.projectDir?.split("/").pop() || "app"}
  REDIS_URL: redis://localhost:6379
`,
};

export function createDevenvGenerateTool(): Tool {
  return {
    name: "nix.devenv.generate",
    description: "Generate a devenv.yaml configuration from specification",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory" },
        language: { type: "string", enum: ["rust", "python", "nodejs", "go", "haskell", "zig"] },
        framework: { type: "string", description: "Framework (optional)" },
        services: { type: "array", items: { type: "string" }, default: ["postgresql", "redis"] },
      },
      required: ["projectDir", "language"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.generate", async (_span) => {
        const options = params as { projectDir: string; language: string; framework?: string; services?: string[] };

        const template = DEVENV_TEMPLATES[options.language];
        if (!template) {
          return { success: false, error: `Unsupported language: ${options.language}` };
        }

        const content = template(options);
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