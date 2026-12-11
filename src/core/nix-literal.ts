// Encoding of untrusted values as Nix literals.
//
// Pipeline templates, module generators and Home Manager generators embed
// user-supplied strings in Nix source. Concatenating them raw lets a value
// close the surrounding string and inject expressions (for example
// `builtins.readFile /etc/hostname`). Every embedded value must therefore go
// through these helpers.

const ATTR_NAME = /^[A-Za-z_][A-Za-z0-9_'-]*$/;

// Nix keywords cannot be used as bare attribute names (`{ if = 1; }` is a
// syntax error), so they are emitted as quoted attributes.
const RESERVED_WORDS = new Set([
  "assert", "else", "if", "in", "inherit", "let", "rec", "then", "with",
]);

/**
 * Render a Nix double-quoted string literal for an arbitrary JavaScript
 * string. The result always parses as a single string literal: quotes,
 * backslashes and `${` interpolation are escaped.
 */
export function nixStringLiteral(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\$/g, "\\$")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

/**
 * Render a static attribute name. Identifiers stay bare; reserved words and
 * anything else are emitted as quoted string attributes.
 */
export function nixAttrName(name: string): string {
  return ATTR_NAME.test(name) && !RESERVED_WORDS.has(name) ? name : nixStringLiteral(name);
}

/** Render a number in a form Nix accepts (`1e-7` is invalid, `1.0e-7` is not). */
function nixNumber(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`Cannot encode non-finite number as a Nix value: ${value}`);
  const text = String(value);
  if (!/[eE]/.test(text)) return text;
  const [mantissa, exponent] = text.split(/[eE]/);
  const normalized = mantissa!.includes(".") ? mantissa : `${mantissa}.0`;
  return `${normalized}e${exponent}`;
}

/**
 * Render a value as a Nix literal: strings are escaped, numbers and booleans
 * are emitted directly, arrays and objects are encoded recursively. This is
 * the structural alternative to text substitution.
 */
export function nixValue(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return nixStringLiteral(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return nixNumber(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[ ]";
    // A leading `-` is a unary operator in Nix, so negative list elements
    // must be parenthesized (`[ -1 ]` is a syntax error).
    const items = value.map((item) => {
      const rendered = nixValue(item);
      return typeof item === "number" && item < 0 ? `(${rendered})` : rendered;
    });
    return `[ ${items.join(" ")} ]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${nixAttrName(key)} = ${nixValue(item)};`);
    return entries.length === 0 ? "{ }" : `{ ${entries.join(" ")} }`;
  }
  throw new Error(`Cannot encode ${typeof value} as a Nix value`);
}
