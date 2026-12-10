// Confinement helpers for tools that generate files from user-provided names.

import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

/** Resolve `name` under `baseDir`, returning null when it escapes the directory. */
export function resolveWithin(baseDir: string, name: string): string | null {
  const base = resolve(baseDir);
  const full = resolve(base, name);
  const rel = relative(base, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return full;
}

/**
 * Resolve a file to write under an existing `baseDir`. Rejects names that
 * escape the directory and existing targets that are symlinks or whose real
 * path is outside the real base directory. The caller must create `baseDir`
 * first.
 */
export async function resolveWritablePath(
  baseDir: string,
  name: string
): Promise<{ path: string } | { error: string }> {
  const base = resolve(baseDir);
  const target = resolveWithin(base, name);
  if (!target) return { error: `${name} resolves outside ${base}` };

  const realBase = await realpath(base);
  try {
    const stats = await lstat(target);
    if (stats.isSymbolicLink()) {
      return { error: `refusing to write through symlink: ${target}` };
    }
    const realTarget = await realpath(target);
    const rel = relative(realBase, realTarget);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      return { error: `refusing to write outside ${realBase}: ${target}` };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { path: target };
}
