// Encoding of untrusted values as Nix literals.
//
// Pipeline templates, module generators and Home Manager generators embed
// user-supplied strings in Nix source. Concatenating them raw lets a value
// close the surrounding string and inject expressions (for example
// `builtins.readFile /etc/hostname`). Every embedded value must therefore go
// through these helpers.

const ATTR_NAME = /^[A-Za-z_][A-Za-z0-9_'-]*$/;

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
 * Render a static attribute name. Identifiers stay bare; anything else is
 * emitted as a quoted string attribute (`{ "a b" = 1; }` is valid Nix).
 */
export function nixAttrName(name: string): string {
  return ATTR_NAME.test(name) ? name : nixStringLiteral(name);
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
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Cannot encode non-finite number as a Nix value: ${value}`);
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[ ${value.map((item) => nixValue(item)).join(" ")} ]`;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${nixAttrName(key)} = ${nixValue(item)};`);
    return entries.length === 0 ? "{ }" : `{ ${entries.join(" ")} }`;
  }
  throw new Error(`Cannot encode ${typeof value} as a Nix value`);
}
