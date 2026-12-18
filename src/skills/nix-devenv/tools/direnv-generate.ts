// tools.nix.direnv.generate implementation

import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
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

// O_NOFOLLOW exists on Linux/macOS; fall back to 0 where it does not.
const O_NOFOLLOW = constants.O_NOFOLLOW ?? 0;
const WRITE_FLAGS = constants.O_WRONLY | constants.O_CREAT | O_NOFOLLOW;

/** Reject any `..` segment before the path is resolved. */
function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]+/).includes("..");
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

function describeWriteError(error: unknown, path: string): string {
  const code = errorCode(error);
  if (code === "EEXIST") {
    return `${path} already exists; pass force: true to overwrite it (the existing file is kept as .envrc.bak)`;
  }
  if (code === "ELOOP") return `refusing to write through a symlink: ${path}`;
  return error instanceof Error ? error.message : String(error);
}

/**
 * Write `content` to `path` without following a symlink in the final
 * component. `exclusive` also refuses an existing file (O_EXCL), so a
 * concurrent create cannot be truncated without a backup.
 */
async function writeNoFollow(path: string, content: string, exclusive: boolean): Promise<void> {
  const flags = WRITE_FLAGS | (exclusive ? constants.O_EXCL : constants.O_TRUNC);
  const handle = await open(path, flags, 0o644);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

/** Read `source` and write it to `destination` without following symlinks. */
async function copyNoFollow(source: string, destination: string): Promise<void> {
  const from = await open(source, constants.O_RDONLY | O_NOFOLLOW);
  let content: Buffer;
  try {
    content = await from.readFile();
  } finally {
    await from.close();
  }
  const to = await open(destination, WRITE_FLAGS | constants.O_TRUNC, 0o644);
  try {
    await to.writeFile(content);
  } finally {
    await to.close();
  }
}

/**
 * Re-resolve the target's parent immediately before a write. Node has no
 * openat-style directory anchoring, so this narrows but does not close the
 * race: a local attacker who can write to projectDir could still swap a
 * parent component between this check and the syscall.
 */
async function parentMismatch(projectDir: string, target: string): Promise<string | undefined> {
  try {
    const [base, parent] = await Promise.all([realpath(projectDir), realpath(dirname(target))]);
    if (base !== parent) return `refusing to write: ${dirname(target)} resolves outside ${base}`;
    return undefined;
  } catch (error) {
    return `refusing to write: cannot verify ${dirname(target)}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function createDirenvGenerateTool(): Tool {
  return {
    name: "nix.direnv.generate",
    description:
      "Generate .envrc for direnv (use flake or use devenv); optionally write it inside projectDir, never runs direnv allow. " +
      "Writes use O_NOFOLLOW and re-check the parent directory, but Node cannot anchor a directory like openat, so a local attacker who can write to projectDir could still race a parent component.",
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

          let parentError = await parentMismatch(projectDir, target.path);
          if (parentError) return errorResult(parentError);

          if (!options.force) {
            try {
              // O_EXCL: a concurrent create fails instead of being truncated.
              await writeNoFollow(target.path, content, true);
            } catch (error) {
              return errorResult(describeWriteError(error, target.path));
            }
            return successResult({ ...summary, path: target.path, written: true, message: DIRENV_ALLOW_NOTE });
          }

          // Force: never truncate a file that was not backed up first.
          let backup: string | undefined;
          try {
            await writeNoFollow(target.path, content, true);
          } catch (error) {
            if (errorCode(error) !== "EEXIST") return errorResult(describeWriteError(error, target.path));

            const backupTarget = await resolveWritablePath(projectDir, ".envrc.bak");
            if ("error" in backupTarget) return errorResult(`refusing to write .envrc.bak: ${backupTarget.error}`);
            parentError = await parentMismatch(projectDir, backupTarget.path);
            if (parentError) return errorResult(parentError);
            try {
              await copyNoFollow(target.path, backupTarget.path);
            } catch (copyError) {
              return errorResult(describeWriteError(copyError, target.path));
            }
            backup = backupTarget.path;

            parentError = await parentMismatch(projectDir, target.path);
            if (parentError) return errorResult(parentError);
            try {
              await writeNoFollow(target.path, content, false);
            } catch (writeError) {
              return errorResult(describeWriteError(writeError, target.path));
            }
          }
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