// tools.nix.direnv.generate implementation

import { access, copyFile, mkdir, writeFile } from "fs/promises";
import { join, resolve } from "path";
import { Tool, ToolResult, errorResult, successResult } from "../../../core/types.js";
import { resolveWritablePath } from "../../../core/safe-path.js";
import { withSpan } from "../../../core/tracing.js";

const MODES = ["flake", "devenv"] as const;
type DirenvMode = (typeof MODES)[number];

const ENVRC_CONTENT: Record<DirenvMode, string> = {
  flake: "use flake\n",
  devenv: "use devenv\n",
};

export const DIRENV_ALLOW_NOTE =
  "This tool never runs `direnv allow`: allowing an .envrc executes shell code, so trusting it is your decision. Review the file, then run `direnv allow` yourself.";

/** Reject any `..` segment before the path is resolved. */
function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]+/).includes("..");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function createDirenvGenerateTool(): Tool {
  return {
    name: "nix.direnv.generate",
    description: "Generate .envrc for direnv (use flake or use devenv); optionally write it inside projectDir, never runs direnv allow",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory the .envrc belongs to" },
        mode: { type: "string", enum: [...MODES], default: "flake", description: "use flake for a flake devShell, use devenv for devenv" },
        write: { type: "boolean", default: false, description: "Write .envrc inside projectDir (default: return content only)" },
        force: { type: "boolean", default: false, description: "Overwrite an existing .envrc, keeping it as .envrc.bak" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.direnv.generate", async (_span) => {
        const options = params as { projectDir?: string; mode?: DirenvMode; write?: boolean; force?: boolean };
        if (typeof options.projectDir !== "string" || options.projectDir.trim() === "") {
          return errorResult("projectDir must be a non-empty string");
        }
        const mode = options.mode ?? "flake";
        if (!MODES.includes(mode)) {
          return errorResult(`Unsupported mode: ${String(mode)}; use one of ${MODES.join(", ")}`);
        }
        const content = ENVRC_CONTENT[mode];
        const projectDir = resolve(options.projectDir);
        const envrcPath = join(projectDir, ".envrc");
        const summary = { projectDir, path: envrcPath, mode, content };

        if (!options.write) {
          return successResult({
            ...summary,
            written: false,
            message: `Preview only (write: false). ${DIRENV_ALLOW_NOTE}`,
          });
        }

        if (hasParentSegment(options.projectDir)) {
          return errorResult(`projectDir must not contain '..' path segments: ${options.projectDir}`);
        }

        try {
          await mkdir(projectDir, { recursive: true });
          const target = await resolveWritablePath(projectDir, ".envrc");
          if ("error" in target) return errorResult(`refusing to write .envrc: ${target.error}`);

          let backup: string | undefined;
          if (await exists(target.path)) {
            if (!options.force) {
              return errorResult(
                `${target.path} already exists; pass force: true to overwrite it (the existing file is kept as .envrc.bak)`
              );
            }
            const backupTarget = await resolveWritablePath(projectDir, ".envrc.bak");
            if ("error" in backupTarget) return errorResult(`refusing to write .envrc.bak: ${backupTarget.error}`);
            await copyFile(target.path, backupTarget.path);
            backup = backupTarget.path;
          }

          await writeFile(target.path, content);
          return successResult({
            ...summary,
            path: target.path,
            written: true,
            ...(backup ? { backup } : {}),
            message: DIRENV_ALLOW_NOTE,
          });
        } catch (error) {
          return errorResult(error instanceof Error ? error.message : String(error));
        }
      });
    },
  };
}