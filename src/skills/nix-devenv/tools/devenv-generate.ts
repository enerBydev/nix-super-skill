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

// devenv services are Nix options in devenv.nix; the YAML keys are just the
// requested names from the tool contract.
const DEVENV_SERVICES: Record<string, string> = {
  postgresql: "postgres",
  redis: "redis",
};

export function createDevenvGenerateTool(): Tool {
  return {
    name: "nix.devenv.generate",
    description: "Generate coherent devenv.yaml and devenv.nix configuration from a specification",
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
        const packages = new Set<string>();
        // poetry lives at the top level of nixpkgs; python312Packages.poetry
        // no longer exists there and made the generated devenv.nix fail to evaluate.
        if (options.language === "python") packages.add("poetry");
        for (const pkg of framework?.packages ?? []) packages.add(pkg);

        const projectDir = resolve(options.projectDir);
        const projectName = basename(projectDir) || "app";
        const env: Record<string, string> = {};
        if (options.framework) env["FRAMEWORK"] = options.framework;
        if (services.includes("postgresql")) {
          env["DATABASE_URL"] = `postgresql://postgres@localhost:5432/${projectName}`;
        }
        if (services.includes("redis")) {
          env["REDIS_URL"] = "redis://localhost:6379";
        }

        // devenv 2.x applies only `packages` from devenv.yaml; languages, env
        // and services are Nix options, so everything but the version marker
        // lives in devenv.nix.
        const yamlContent = stringify({ version: 1 });
        const nixContent = generateDevenvNix({
          projectName,
          language: options.language,
          languageVersion: language["version"],
          packages: Array.from(packages),
          services,
          env,
        });
        const devenvPath = join(projectDir, "devenv.yaml");
        const nixPath = join(projectDir, "devenv.nix");

        await mkdir(projectDir, { recursive: true });
        await writeFile(devenvPath, yamlContent);
        await writeFile(nixPath, nixContent);

        return {
          success: true,
          data: { path: devenvPath, content: yamlContent, nixPath, nixContent },
        };
      });
    },
  };
}

function nixString(value: string): string {
  return JSON.stringify(value);
}

export interface DevenvNixOptions {
  projectName: string;
  language: string;
  languageVersion?: string;
  packages: string[];
  services: string[];
  env: Record<string, string>;
}

export function generateDevenvNix(options: DevenvNixOptions): string {
  const { projectName, language, languageVersion, packages, services, env } = options;
  const sections: string[] = [];

  if (language !== "generic") {
    const version = languageVersion ? ` ${languageVersion}` : "";
    sections.push(`  # ${language}${version}\n  languages.${language}.enable = true;`);
  }
  if (packages.length > 0) {
    sections.push(`  packages = [ ${packages.map((pkg) => `pkgs.${pkg}`).join(" ")} ];`);
  }
  for (const service of services) {
    sections.push(`  services.${DEVENV_SERVICES[service] ?? service}.enable = true;`);
  }
  if (Object.keys(env).length > 0) {
    const envLines = Object.entries(env)
      .map(([name, value]) => `    ${name} = ${nixString(value)};`)
      .join("\n");
    sections.push(`  env = {\n${envLines}\n  };`);
  }

  const shellMessage = `devenv shell for ${projectName}`.replace(/\$\{/g, "''${");
  sections.push(`  enterShell = ''
    echo "${shellMessage}"
  '';`);

  return `{ pkgs, ... }:

{
${sections.join("\n\n")}
}
`;
}
