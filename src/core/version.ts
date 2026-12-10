// Single source of truth for the version reported in runtime metadata.
//
// The value is read from the package manifest at runtime instead of being
// hardcoded, so a release bump cannot leave server metadata stale. The relative
// path is the same from src/ (tests) and dist/ (published package):
// <root>/src/core/version.ts and <root>/dist/core/version.js both resolve
// ../../package.json to the package root.

import { createRequire } from "node:module";

const requireFromHere = createRequire(import.meta.url);

let cached: string | undefined;

export function packageVersion(): string {
  if (cached !== undefined) return cached;
  try {
    const manifest = requireFromHere("../../package.json") as { version?: unknown };
    cached = typeof manifest.version === "string" && manifest.version.length > 0 ? manifest.version : "0.0.0";
  } catch {
    // A missing or unreadable manifest must never prevent the server from
    // starting; metadata degrades to an explicit unknown version.
    cached = "0.0.0";
  }
  return cached;
}
