// tools.nix.flake.template implementation

import { Tool } from "../../../core/types.js";
import { ToolResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

const BUILTIN_TEMPLATES = [
  "templates#rust-app",
  "templates#python-pkg",
  "templates#nodejs-app",
  "templates#go-service",
  "templates#haskell-lib",
  "templates#nixos-module",
  "templates#devenv-project",
  "templates#simple-package",
  "templates#fullstack-rust-react",
  "templates#fullstack-python-react",
];

export function createFlakeTemplateTool(): Tool {
  return {
    name: "nix.flake.template",
    description: "List available flake templates or create from template",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "show", "create"], default: "list" },
        template: { type: "string", description: "Template name for show/create" },
        targetDir: { type: "string", description: "Target directory for create" },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.template", async (_span) => {
        const options = params as unknown as { action: "list" | "show" | "create"; template?: string; targetDir?: string };

        switch (options.action) {
          case "list":
            return {
              success: true,
              data: {
                templates: BUILTIN_TEMPLATES.map(t => ({
                  name: t.replace("templates#", ""),
                  source: "builtin",
                  description: getTemplateDescription(t),
                })),
              },
            };

          case "show":
            if (!options.template) {
              return { success: false, error: "Template name required for show" };
            }
            return {
              success: true,
              data: {
                template: options.template,
                description: getTemplateDescription(`templates#${options.template}`),
                files: getTemplateFiles(options.template),
              },
            };

          case "create":
            if (!options.template || !options.targetDir) {
              return { success: false, error: "Template and targetDir required for create" };
            }
            // This would use nix flake init under the hood
            return {
              success: true,
              data: {
                message: `Use nix.flake.init with template "github:nix-super-skill/templates#${options.template}"`,
              },
            };

          default:
            return { success: false, error: `Unknown action: ${options.action}` };
        }
      });
    },
  };
}

function getTemplateDescription(template: string): string {
  const descriptions: Record<string, string> = {
    "templates#rust-app": "Rust application with cargo, devenv, and CI",
    "templates#python-pkg": "Python package with poetry, devenv, and CI",
    "templates#nodejs-app": "Node.js application with pnpm, devenv, and CI",
    "templates#go-service": "Go microservice with devenv and CI",
    "templates#haskell-lib": "Haskell library with cabal, devenv, and CI",
    "templates#nixos-module": "NixOS module with tests and documentation",
    "templates#devenv-project": "Generic devenv project with services",
    "templates#simple-package": "Minimal nixpkgs package",
    "templates#fullstack-rust-react": "Fullstack Rust (Axum) + React (Vite) with shared types",
    "templates#fullstack-python-react": "Fullstack Python (FastAPI) + React (Vite)",
  };
  return descriptions[template] ?? "No description available";
}

function getTemplateFiles(template: string): string[] {
  const files: Record<string, string[]> = {
    "rust-app": ["flake.nix", "devenv.yaml", "Cargo.toml", "src/main.rs", ".github/workflows/ci.yml", "README.md"],
    "python-pkg": ["flake.nix", "devenv.yaml", "pyproject.toml", "src/mypkg/__init__.py", ".github/workflows/ci.yml", "README.md"],
    "nodejs-app": ["flake.nix", "devenv.yaml", "package.json", "src/index.ts", ".github/workflows/ci.yml", "README.md"],
    "go-service": ["flake.nix", "devenv.yaml", "go.mod", "main.go", ".github/workflows/ci.yml", "README.md"],
    "haskell-lib": ["flake.nix", "devenv.yaml", "mylib.cabal", "src/MyLib.hs", ".github/workflows/ci.yml", "README.md"],
    "nixos-module": ["flake.nix", "modules/myservice.nix", "tests/vm.nix", "README.md"],
    "devenv-project": ["flake.nix", "devenv.yaml", ".envrc", "README.md"],
    "simple-package": ["flake.nix", "pkgs/mypkg/default.nix", "README.md"],
    "fullstack-rust-react": ["flake.nix", "devenv.yaml", "Cargo.toml", "frontend/package.json", "shared/", ".github/workflows/ci.yml"],
    "fullstack-python-react": ["flake.nix", "devenv.yaml", "pyproject.toml", "frontend/package.json", "shared/", ".github/workflows/ci.yml"],
  };
  return files[template] ?? [];
}