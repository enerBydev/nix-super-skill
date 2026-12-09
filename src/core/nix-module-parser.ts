// Lightweight structural parser for NixOS module option declarations.
//
// It never evaluates Nix. It tokenizes the module source (handling comments,
// quoted strings, indented strings and string interpolation) and follows the
// attribute-set structure around `options` declarations to collect option
// names and their descriptions.

export interface ParsedModuleOption {
  name: string;
  description: string;
}

export interface ParseModuleOptionsLimits {
  maxOptions?: number;
  maxDescriptionLength?: number;
}

interface Token {
  kind: "ident" | "string" | "punct";
  value: string;
}

const OPTION_CONSTRUCTORS = new Set([
  "mkOption",
  "mkEnableOption",
  "mkPackageOption",
  "mkOptionRec",
  "mkDisableOption",
  "mkSinkUndeclaredOptions",
]);

const DEFAULT_MAX_OPTIONS = 200;
const DEFAULT_MAX_DESCRIPTION_LENGTH = 1000;
const MAX_PARSE_STEPS = 100_000;

function isIdentChar(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9") ||
    ch === "_" ||
    ch === "-" ||
    ch === "'"
  );
}

function decodeEscape(ch: string): string {
  switch (ch) {
    case "n": return "\n";
    case "t": return "\t";
    case "r": return "\r";
    default: return ch;
  }
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const length = source.length;
  let i = 0;

  while (i < length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i++;
      continue;
    }
    if (ch === "#") {
      while (i < length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i = Math.min(length, i + 2);
      continue;
    }
    if (ch === '"') {
      const result = readDoubleQuoted(source, i);
      tokens.push(result.token);
      i = result.next;
      continue;
    }
    if (ch === "'" && source[i + 1] === "'") {
      const result = readIndentedString(source, i);
      tokens.push(result.token);
      i = result.next;
      continue;
    }
    if (isIdentChar(ch)) {
      let j = i + 1;
      while (j < length && isIdentChar(source[j]!)) j++;
      tokens.push({ kind: "ident", value: source.slice(i, j) });
      i = j;
      continue;
    }
    tokens.push({ kind: "punct", value: ch });
    i++;
  }

  return tokens;
}

function readDoubleQuoted(source: string, start: number): { token: Token; next: number } {
  const length = source.length;
  let value = "";
  let i = start + 1;

  while (i < length) {
    const ch = source[i]!;
    if (ch === "\\") {
      const escaped = source[i + 1];
      if (escaped !== undefined) value += decodeEscape(escaped);
      i += 2;
      continue;
    }
    if (ch === '"') {
      i++;
      break;
    }
    if (ch === "$" && source[i + 1] === "{") {
      const end = skipInterpolation(source, i + 2);
      value += source.slice(i, end);
      i = end;
      continue;
    }
    value += ch;
    i++;
  }

  return { token: { kind: "string", value }, next: i };
}

function readIndentedString(source: string, start: number): { token: Token; next: number } {
  const length = source.length;
  let value = "";
  let i = start + 2;

  while (i < length) {
    const ch = source[i]!;
    if (ch === "'" && source[i + 1] === "'") {
      const third = source[i + 2];
      if (third === "'" || third === "$") {
        // '' escape: ''' -> '' and ''$ -> $
        value += third === "$" ? "$" : "''";
        i += 3;
        continue;
      }
      i += 2;
      break;
    }
    if (ch === "\\") {
      const escaped = source[i + 1];
      if (escaped !== undefined) value += decodeEscape(escaped);
      i += 2;
      continue;
    }
    if (ch === "$" && source[i + 1] === "{") {
      const end = skipInterpolation(source, i + 2);
      value += source.slice(i, end);
      i = end;
      continue;
    }
    value += ch;
    i++;
  }

  return { token: { kind: "string", value }, next: i };
}

function skipInterpolation(source: string, start: number): number {
  const length = source.length;
  let depth = 1;
  let i = start;

  while (i < length && depth > 0) {
    const ch = source[i]!;
    if (ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      depth--;
      i++;
      continue;
    }
    if (ch === '"') {
      i = readDoubleQuoted(source, i).next;
      continue;
    }
    if (ch === "'" && source[i + 1] === "'") {
      i = readIndentedString(source, i).next;
      continue;
    }
    if (ch === "#") {
      while (i < length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i < length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i = Math.min(length, i + 2);
      continue;
    }
    i++;
  }

  return i;
}

function isPunct(token: Token | undefined, value: string): boolean {
  return token?.kind === "punct" && token.value === value;
}

function readAttrPath(
  tokens: Token[],
  start: number,
  end: number
): { segments: string[]; next: number } | null {
  const segments: string[] = [];
  let i = start;

  while (i < end) {
    const token = tokens[i]!;
    if (token.kind !== "ident" && token.kind !== "string") break;
    segments.push(token.value);
    i++;
    if (i < end && isPunct(tokens[i], ".")) {
      i++;
      continue;
    }
    break;
  }

  return segments.length > 0 ? { segments, next: i } : null;
}

function matchBrace(tokens: Token[], open: number, end: number): number {
  let depth = 0;
  for (let i = open; i < end; i++) {
    const token = tokens[i]!;
    if (token.kind !== "punct") continue;
    if (token.value === "{") depth++;
    else if (token.value === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return end;
}

function skipValue(tokens: Token[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const token = tokens[i]!;
    if (token.kind !== "punct") continue;
    if (token.value === "{" || token.value === "(" || token.value === "[") {
      depth++;
      continue;
    }
    if (token.value === "}" || token.value === ")" || token.value === "]") {
      if (depth === 0) return i;
      depth--;
      continue;
    }
    if (token.value === ";" && depth === 0) return i + 1;
  }
  return end;
}

function skipToSemicolon(tokens: Token[], start: number, end: number): number {
  let depth = 0;
  for (let i = start; i < end; i++) {
    const token = tokens[i]!;
    if (token.kind !== "punct") continue;
    if (token.value === "{" || token.value === "(" || token.value === "[") depth++;
    else if (token.value === "}" || token.value === ")" || token.value === "]") depth = Math.max(0, depth - 1);
    else if (token.value === ";" && depth === 0) return i;
  }
  return end;
}

function skipLet(tokens: Token[], start: number, end: number): number {
  let letDepth = 1;
  let depth = 0;

  for (let i = start; i < end; i++) {
    const token = tokens[i]!;
    if (token.kind === "punct") {
      if (token.value === "{" || token.value === "(" || token.value === "[") depth++;
      else if (token.value === "}" || token.value === ")" || token.value === "]") depth = Math.max(0, depth - 1);
      continue;
    }
    if (token.kind === "ident" && depth === 0) {
      if (token.value === "let") letDepth++;
      else if (token.value === "in") {
        letDepth--;
        if (letDepth === 0) return i + 1;
      }
    }
  }

  return end;
}

// Find the attribute set that a value starts with, skipping the wrappers that
// commonly appear in module files (`rec`, `with lib;`, `let ... in`).
function findBlockStart(tokens: Token[], start: number, end: number): number | null {
  let i = start;
  let steps = 0;

  while (i < end && steps++ < 1000) {
    const token = tokens[i]!;
    if (isPunct(token, "{")) return i;
    if (token.kind === "ident" && token.value === "rec") {
      i++;
      continue;
    }
    if (token.kind === "ident" && token.value === "with") {
      i = Math.min(end, skipToSemicolon(tokens, i + 1, end) + 1);
      continue;
    }
    if (token.kind === "ident" && token.value === "let") {
      i = skipLet(tokens, i + 1, end);
      continue;
    }
    if (isPunct(token, "(")) {
      i++;
      continue;
    }
    return null;
  }

  return null;
}

function findOptionConstructor(tokens: Token[], start: number, end: number): number | null {
  const stop = Math.min(end, start + 6);
  for (let i = start; i < stop; i++) {
    const token = tokens[i]!;
    if (token.kind === "ident") {
      if (OPTION_CONSTRUCTORS.has(token.value)) return i;
      continue;
    }
    if (token.kind === "punct" && (token.value === "." || token.value === "(")) continue;
    break;
  }
  return null;
}

function findNextBlock(tokens: Token[], start: number, end: number): number | null {
  for (let i = start; i < end; i++) {
    if (isPunct(tokens[i], "{")) return i;
    if (isPunct(tokens[i], ";") || isPunct(tokens[i], "}")) return null;
  }
  return null;
}

function normalizeDescription(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

function readStringExpression(tokens: Token[], start: number, end: number): string {
  const parts: string[] = [];
  let depth = 0;
  let steps = 0;

  for (let i = start; i < end && steps++ < MAX_PARSE_STEPS; i++) {
    const token = tokens[i]!;
    if (token.kind === "punct") {
      if (token.value === "{" || token.value === "(" || token.value === "[") depth++;
      else if (token.value === "}" || token.value === ")" || token.value === "]") {
        if (depth === 0) break;
        depth--;
      } else if (token.value === ";" && depth === 0) break;
    } else if (token.kind === "string") {
      parts.push(token.value);
    }
  }

  return normalizeDescription(parts.join(" "));
}

function findFieldString(tokens: Token[], start: number, end: number, field: string): string {
  let i = start;
  let steps = 0;

  while (i < end && steps++ < MAX_PARSE_STEPS) {
    const path = readAttrPath(tokens, i, end);
    if (!path) {
      i++;
      continue;
    }
    if (path.next < end && isPunct(tokens[path.next], "=")) {
      const valueStart = path.next + 1;
      if (path.segments.length === 1 && path.segments[0] === field) {
        const value = readStringExpression(tokens, valueStart, end);
        if (value) return value;
      }
      i = skipValue(tokens, valueStart, end);
      continue;
    }
    i = path.next;
  }

  return "";
}

function describeOption(tokens: Token[], constructorIndex: number, end: number): string {
  const constructor = tokens[constructorIndex]!.value;
  const block = findNextBlock(tokens, constructorIndex + 1, end);

  if (block !== null) {
    const close = matchBrace(tokens, block, end);
    const description = findFieldString(tokens, block + 1, close, "description");
    if (description) return description;
  }

  if (constructor === "mkEnableOption" || constructor === "mkPackageOption") {
    for (let i = constructorIndex + 1; i < end; i++) {
      const token = tokens[i]!;
      if (token.kind === "string") return normalizeDescription(token.value);
      if (isPunct(token, ";") || isPunct(token, "}")) break;
    }
  }

  return "";
}

export function parseNixModuleOptions(
  source: string,
  limits: ParseModuleOptionsLimits = {}
): ParsedModuleOption[] {
  const maxOptions = limits.maxOptions ?? DEFAULT_MAX_OPTIONS;
  const maxDescriptionLength = limits.maxDescriptionLength ?? DEFAULT_MAX_DESCRIPTION_LENGTH;
  const tokens = tokenize(source);
  const options: ParsedModuleOption[] = [];
  const seen = new Set<string>();

  const record = (path: string[], description: string): void => {
    if (options.length >= maxOptions) return;
    const segments = path[0] === "options" ? path.slice(1) : path;
    if (segments.length === 0) return;
    const name = segments.join(".");
    if (seen.has(name)) return;
    seen.add(name);
    options.push({
      name,
      description: truncate(normalizeDescription(description), maxDescriptionLength),
    });
  };

  const parseAttrSet = (base: string[], start: number, end: number): void => {
    let i = start;
    let steps = 0;

    while (i < end && steps++ < MAX_PARSE_STEPS) {
      const path = readAttrPath(tokens, i, end);
      if (!path) {
        i++;
        continue;
      }
      if (path.next < end && isPunct(tokens[path.next], "=")) {
        const fullPath = [...base, ...path.segments];
        const next = parseValue(fullPath, path.next + 1, end);
        i = next > i ? next : path.next + 1;
        continue;
      }
      i = path.next;
    }
  };

  const parseValue = (path: string[], start: number, end: number): number => {
    const block = findBlockStart(tokens, start, end);
    if (block !== null) {
      const close = matchBrace(tokens, block, end);
      parseAttrSet(path, block + 1, close);
      return close + 1;
    }

    const constructor = findOptionConstructor(tokens, start, end);
    if (constructor !== null) {
      record(path, describeOption(tokens, constructor, end));
    }
    return skipValue(tokens, start, end);
  };

  // Trigger on every `options...` assignment. Nested option blocks are handled
  // by parseAttrSet, and the loop skips past a block once parsed.
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== "ident" || token.value !== "options") continue;
    // `config.options` is not the top-level options tree.
    if (isPunct(tokens[i - 1], ".")) continue;
    const path = readAttrPath(tokens, i, tokens.length);
    if (!path || !isPunct(tokens[path.next], "=")) continue;
    const next = parseValue(path.segments, path.next + 1, tokens.length);
    if (next > i) i = next - 1;
  }

  return options;
}
