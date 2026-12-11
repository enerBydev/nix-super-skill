import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageVersion } from "../../../src/core/version.js";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

describe("package version", () => {
  it("reports the version from package.json instead of a hardcoded value", () => {
    const manifest = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };
    expect(packageVersion()).toBe(manifest.version);
  });
});
