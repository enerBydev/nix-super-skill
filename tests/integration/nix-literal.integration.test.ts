import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { NixExecutor } from "../../src/core/nix-executor.js";
import { nixStringLiteral, nixValue } from "../../src/core/nix-literal.js";

const nixAvailable = spawnSync("nix", ["--version"], { timeout: 5000 }).status === 0;

const PAYLOADS = [
  '"; builtins.readFile /etc/hostname; #',
  "${builtins.readFile /etc/hostname}",
  "plain",
  "",
  'quote " and dollar ${ and backslash \\',
  "line\nbreak\ttab",
  "''${indented}''",
  "unicode ñ 🦊",
];

describe("Nix literal encoding against the real Nix parser", () => {
  const executor = new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: ["nix-command"],
    sandbox: true,
    maxBuildTime: 60000,
  });

  it.skipIf(!nixAvailable)("round-trips every adversarial string payload", async () => {
    for (const payload of PAYLOADS) {
      const result = await executor.eval({ expression: nixStringLiteral(payload) });
      expect(result.success, result.success ? undefined : result.error).toBe(true);
      if (result.success) expect(result.data).toBe(payload);
    }
  });

  it.skipIf(!nixAvailable)("round-trips structured values", async () => {
    const value = {
      name: 'x"; builtins.readFile /etc/hostname; #',
      "weird key": ["a${b}", 1, true, null],
      nested: { "${x}": "y" },
    };
    const result = await executor.eval({ expression: nixValue(value) });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toEqual(value);
  });

  it.skipIf(!nixAvailable)("round-trips reserved attribute names and numeric edge cases", async () => {
    const value = {
      if: 1,
      then: "x",
      inherit: [true],
      rec: { in: null },
      numbers: [-1, 1e-7, 1e21, 0.5],
    };
    const result = await executor.eval({ expression: nixValue(value) });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data).toEqual(value);
  });
});
