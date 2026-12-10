// tools.nix.devenv.export implementation

import { access, mkdir, writeFile } from "fs/promises";
import { dirname, join, resolve } from "path";
import { stringify } from "yaml";
import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { ToolResult, errorResult, successResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

const FORMATS = ["github-actions", "gitlab-ci", "docker-compose"] as const;
type ExportFormat = typeof FORMATS[number];

async function assertProject(projectDir: string): Promise<string | undefined> {
  const dir = resolve(projectDir);
  try {
    await access(join(dir, "devenv.yaml"));
  } catch {
    return `devenv.yaml not found in ${dir}; run nix.devenv.generate first or pass a devenv project directory`;
  }
  try {
    await access(join(dir, "devenv.nix"));
  } catch {
    return `devenv.nix not found in ${dir}; devenv 2.x requires it (run nix.devenv.generate or devenv init)`;
  }
  return undefined;
}

function githubActionsWorkflow(): string {
  return stringify({
    name: "devenv",
    on: ["push", "pull_request"],
    jobs: {
      test: {
        "runs-on": "ubuntu-latest",
        steps: [
          { uses: "actions/checkout@v4" },
          { uses: "cachix/install-nix-action@v31" },
          { name: "Install devenv", run: "nix profile install nixpkgs#devenv" },
          { name: "Run devenv tests", run: "devenv test" },
        ],
      },
    },
  });
}

function gitlabCiPipeline(): string {
  return stringify({
    "devenv-test": {
      image: "nixos/nix:latest",
      script: [
        "nix --extra-experimental-features 'nix-command flakes' profile install nixpkgs#devenv",
        "devenv test",
      ],
    },
  });
}

export function createDevenvExportTool(_executor: NixExecutor): Tool {
  return {
    name: "nix.devenv.export",
    description: "Export a devenv project to CI configuration (GitHub Actions or GitLab CI)",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory containing devenv.yaml and devenv.nix" },
        format: { type: "string", enum: [...FORMATS], default: "github-actions", description: "Export format; docker-compose is not available in devenv 2.x" },
        output: { type: "string", description: "Output file path (default: return content only)" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.devenv.export", async (_span) => {
        const options = params as { projectDir: string; format?: ExportFormat; output?: string };
        const format = options.format ?? "github-actions";

        const projectError = await assertProject(options.projectDir);
        if (projectError) return errorResult(projectError, { projectDir: options.projectDir });

        if (format === "docker-compose") {
          return errorResult(
            "devenv 2.x has no Docker Compose export (the old `devenv export` subcommand was removed); use nix.devenv.up or `devenv processes` to run services, or choose github-actions/gitlab-ci",
            { format }
          );
        }

        const content = format === "github-actions" ? githubActionsWorkflow() : gitlabCiPipeline();
        if (options.output) {
          const output = resolve(options.output);
          await mkdir(dirname(output), { recursive: true });
          await writeFile(output, content);
          return successResult({ format, output, content });
        }
        return successResult({ format, content });
      });
    },
  };
}
