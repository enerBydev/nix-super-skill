// tools.nix.direnv.generate implementation

import { constants } from "node:fs";
import { mkdir, open, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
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
async function writeNoFollow(path: string, content: string | Buffer, exclusive: boolean): Promise<void> {
  const flags = WRITE_FLAGS | (exclusive ? constants.O_EXCL : constants.O_TRUNC);
  const handle = await open(path, flags, 0o644);
  try {
    await handle.writeFile(content);
  } finally {
    await handle.close();
  }
}

/** Read `source` without following a symlink in the final component. */
async function readNoFollow(source: string): Promise<Buffer> {
  const handle = await open(source, constants.O_RDONLY | O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

interface DirIdentity {
  dev: number;
  ino: number;
}

/** Identity of the directory a path resolves to (follows symlinks). */
async function directoryIdentity(path: string): Promise<DirIdentity> {
  const stats = await stat(path);
  if (!stats.isDirectory()) throw new Error(`${path} is not a directory`);
  return { dev: stats.dev, ino: stats.ino };
}

/**
 * Re-open the project directory immediately before a write and compare its
 * identity (device + inode) with the one captured after validation. This
 * catches a project directory swapped for a symlink to another directory.
 * Node has no openat-style anchoring, so an ancestor swap between this check
 * and the path-based write remains possible.
 */
async function identityMismatch(projectDir: string, expected: DirIdentity): Promise<string | undefined> {
  try {
    const handle = await open(projectDir, constants.O_RDONLY);
    try {
      const stats = await handle.stat();
      if (!stats.isDirectory()) return `refusing to write: ${projectDir} is no longer a directory`;
      if (stats.dev !== expected.dev || stats.ino !== expected.ino) {
        return `refusing to write: ${projectDir} changed identity since validation (it may have been swapped for another directory)`;
      }
      return undefined;
    } finally {
      await handle.close();
    }
  } catch (error) {
    return `refusing to write: cannot verify ${projectDir}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function createDirenvGenerateTool(): Tool {
  return {
    name: "nix.direnv.generate",
    description:
      "Generate .envrc for direnv (use flake or use devenv); optionally write it inside projectDir, never runs direnv allow. " +
      "Writes open the final path with O_NOFOLLOW and re-open the project directory to compare its device/inode identity before each write, but Node cannot anchor a directory like openat, so a local attacker who can write to projectDir could still race an ancestor component.",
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

          const projectIdentity = await directoryIdentity(projectDir);
          let identityError = await identityMismatch(projectDir, projectIdentity);
          if (identityError) return errorResult(identityError);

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

            let existing: Buffer;
            try {
              existing = await readNoFollow(target.path);
            } catch (readError) {
              return errorResult(describeWriteError(readError, target.path));
            }
            identityError = await identityMismatch(projectDir, projectIdentity);
            if (identityError) return errorResult(identityError);
            try {
              await writeNoFollow(backupTarget.path, existing, false);
            } catch (backupError) {
              return errorResult(describeWriteError(backupError, backupTarget.path));
            }
            backup = backupTarget.path;

            identityError = await identityMismatch(projectDir, projectIdentity);
            if (identityError) return errorResult(identityError);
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