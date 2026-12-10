// tools.nix.flake.template implementation

import { cp, mkdir, readdir, stat } from "fs/promises";
import { join, resolve } from "path";
import { fileURLToPath } from "url";
import { Tool } from "../../../core/types.js";
import { ToolResult, errorResult, successResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

// Templates ship with the package: copy-assets copies
// src/skills/nix-flakes/templates into dist/skills/nix-flakes/templates.
export const TEMPLATES_DIR = fileURLToPath(new URL("../templates/", import.meta.url));

const TEMPLATE_DESCRIPTIONS: Record<string, string> = {
  "rust-app": "Rust application with cargo, devenv, and CI",
  "python-pkg": "Python package with poetry, devenv, and CI",
  "nodejs-app": "Node.js application with pnpm, devenv, and CI",
  "go-service": "Go microservice with devenv and CI",
  "haskell-lib": "Haskell library with cabal, devenv, and CI",
  "nixos-module": "NixOS module with tests and documentation",
  "devenv-project": "Generic devenv project with services",
  "simple-package": "Minimal nixpkgs package",
  "fullstack-rust-react": "Fullstack Rust (Axum) + React (Vite) with shared types",
  "fullstack-python-react": "Fullstack Python (FastAPI) + React (Vite)",
  "migrated-project": "Migration target for shell.nix projects",
};

export async function listTemplateNames(): Promise<string[]> {
  try {
    const entries = await readdir(TEMPLATES_DIR, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

export async function templateExists(name: string): Promise<boolean> {
  if (!name || name.includes("/") || name.includes(":") || name.startsWith(".")) return false;
  try {
    return (await stat(join(TEMPLATES_DIR, name))).isDirectory();
  } catch {
    return false;
  }
}

async function templateFiles(templateDir: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(templateDir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...await templateFiles(join(templateDir, entry.name), relative));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files.sort();
}

export interface TemplateCreateResult {
  template: string;
  targetDir: string;
  files: string[];
  flakePath: string;
}

// Copies a packaged template into targetDir. Shared by nix.flake.template
// (create) and nix.flake.init (when the template is a packaged name).
export async function createFromTemplate(template: string, targetDir: string): Promise<ToolResult<TemplateCreateResult>> {
  if (!(await templateExists(template))) {
    return errorResult(`Unknown template: ${template}`, { templates: await listTemplateNames() });
  }
  const resolvedTarget = resolve(targetDir);
  try {
    const existing = await stat(resolvedTarget).catch(() => undefined);
    if (existing) {
      if (!existing.isDirectory()) {
        return errorResult(`Target exists and is not a directory: ${resolvedTarget}`, { targetDir: resolvedTarget });
      }
      if ((await readdir(resolvedTarget)).length > 0) {
        return errorResult(`Target directory is not empty: ${resolvedTarget}; choose an empty target directory`, {
          targetDir: resolvedTarget,
        });
      }
    }
    await mkdir(resolvedTarget, { recursive: true });
    await cp(join(TEMPLATES_DIR, template), resolvedTarget, { recursive: true, force: true });
  } catch (error) {
    return errorResult(error instanceof Error ? error.message : String(error), { targetDir: resolvedTarget });
  }
  const files = await templateFiles(resolvedTarget);
  return successResult({
    template,
    targetDir: resolvedTarget,
    files,
    flakePath: join(resolvedTarget, "flake.nix"),
  });
}

function templateDescription(name: string): string {
  return TEMPLATE_DESCRIPTIONS[name] ?? "No description available";
}

export function createFlakeTemplateTool(): Tool {
  return {
    name: "nix.flake.template",
    description: "List packaged flake templates, show their files, or create a project from one",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "show", "create"], default: "list" },
        template: { type: "string", description: "Template name for show/create (see action=list)" },
        targetDir: { type: "string", description: "Target directory for create" },
      },
      required: [],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.template", async (_span) => {
        const options = params as { action?: "list" | "show" | "create"; template?: string; targetDir?: string };
        const action = options.action ?? "list";

        switch (action) {
          case "list": {
            const names = await listTemplateNames();
            return successResult({
              templates: names.map((name) => ({
                name,
                source: "packaged",
                description: templateDescription(name),
              })),
            });
          }

          case "show": {
            if (!options.template) {
              return errorResult("Template name required for show");
            }
            if (!(await templateExists(options.template))) {
              return errorResult(`Unknown template: ${options.template}`, { templates: await listTemplateNames() });
            }
            return successResult({
              template: options.template,
              description: templateDescription(options.template),
              files: await templateFiles(join(TEMPLATES_DIR, options.template)),
            });
          }

          case "create": {
            if (!options.template || !options.targetDir) {
              return errorResult("Template and targetDir required for create");
            }
            const created = await createFromTemplate(options.template, options.targetDir);
            if (!created.success) return created;
            return successResult({
              ...created.data,
              message: `${options.template} template created at ${created.data?.targetDir}`,
            });
          }

          default:
            return errorResult(`Unknown action: ${String(action)}`);
        }
      });
    },
  };
}
