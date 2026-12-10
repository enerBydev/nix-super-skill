import { describe, expect, it } from "vitest";
import { nixAttrName, nixStringLiteral, nixValue } from "../../../src/core/nix-literal.js";

// Structural checks only: these run without a Nix binary. The integration
// suite round-trips the same payloads through the real Nix parser.
function unescapedIndexes(literal: string, target: string): number[] {
  const body = literal.slice(1, -1);
  const found: number[] = [];
  let backslashes = 0;
  for (let i = 0; i < body.length; i++) {
    const char = body[i]!;
    if (char === "\\") {
      backslashes++;
      continue;
    }
    if (char === target && backslashes % 2 === 0) found.push(i);
    backslashes = 0;
  }
  return found;
}

const PAYLOADS = [
  '"; builtins.readFile /etc/hostname; #',
  "${builtins.readFile /etc/hostname}",
  "plain",
  "",
  'quote " and dollar ${ and backslash \\',
  "line\nbreak\ttab",
  "''${indented}''",
];

describe("nixStringLiteral", () => {
  it.each(PAYLOADS)("emits exactly one string literal for %j", (payload) => {
    const literal = nixStringLiteral(payload);
    expect(literal.startsWith('"')).toBe(true);
    expect(literal.endsWith('"')).toBe(true);
    expect(unescapedIndexes(literal, '"')).toEqual([]);
    expect(literal.replace(/\\\$|\$/g, (match) => (match === "$" ? "<RAW DOLLAR>" : ""))).not.toContain("<RAW DOLLAR>");
    // Every `${` in the output is escaped.
    for (let i = 0; i < literal.length; i++) {
      if (literal.startsWith("${", i)) expect(literal[i - 1]).toBe("\\");
    }
  });

  it("escapes the characters Nix treats specially", () => {
    expect(nixStringLiteral('a"b')).toBe('"a\\"b"');
    expect(nixStringLiteral("a\\b")).toBe('"a\\\\b"');
    expect(nixStringLiteral("a${b}")).toBe('"a\\${b}"');
    expect(nixStringLiteral("a\nb\tc\rd")).toBe('"a\\nb\\tc\\rd"');
  });
});

describe("nixAttrName", () => {
  it("keeps identifiers bare and quotes everything else", () => {
    expect(nixAttrName("services")).toBe("services");
    expect(nixAttrName("my-service")).toBe("my-service");
    expect(nixAttrName("a b")).toBe('"a b"');
    expect(nixAttrName('x"; evil = true; y = "')).toBe('"x\\"; evil = true; y = \\""');
    expect(nixAttrName("${x}")).toBe('"\\${x}"');
  });
});

describe("nixValue", () => {
  it("encodes scalars, arrays and objects", () => {
    expect(nixValue("x")).toBe('"x"');
    expect(nixValue(42)).toBe("42");
    expect(nixValue(true)).toBe("true");
    expect(nixValue(null)).toBe("null");
    expect(nixValue(["a", 1])).toBe('[ "a" 1 ]');
    expect(nixValue({ name: "demo", "weird key": [1, false] })).toBe('{ name = "demo"; "weird key" = [ 1 false ]; }');
    expect(nixValue({})).toBe("{ }");
    expect(nixValue([])).toBe("[  ]");
  });

  it("rejects values that have no Nix literal", () => {
    expect(() => nixValue(undefined)).toThrow(/Cannot encode undefined/);
    expect(() => nixValue(() => 1)).toThrow(/Cannot encode function/);
    expect(() => nixValue(Number.NaN)).toThrow(/non-finite/);
  });
});
