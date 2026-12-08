// Offline policy for the TypeScript 7 readiness record.
//
// The policy reads only package.json, package-lock.json, and the checked-in
// readiness record. It never queries the registry: when upstream metadata
// changes, the lockfile changes with it and this policy re-evaluates.

export const TYPESCRIPT_7_TARGET = "7.0.2";

const VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseVersion(input) {
  const match = VERSION_PATTERN.exec(String(input).trim());
  if (!match) throw new Error(`Unsupported version: ${input}`);
  return {
    major: Number(match[1]),
    minor: match[2] === undefined ? 0 : Number(match[2]),
    patch: match[3] === undefined ? 0 : Number(match[3]),
    precision: match[3] !== undefined ? 3 : match[2] !== undefined ? 2 : 1,
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function comparePrerelease(left, right) {
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumeric = /^\d+$/.test(a);
    const bNumeric = /^\d+$/.test(b);
    if (aNumeric && bNumeric) return Number(a) < Number(b) ? -1 : 1;
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
}

export function compareVersions(left, right) {
  const a = typeof left === "string" ? parseVersion(left) : left;
  const b = typeof right === "string" ? parseVersion(right) : right;
  for (const part of ["major", "minor", "patch"]) {
    if (a[part] !== b[part]) return a[part] < b[part] ? -1 : 1;
  }
  return comparePrerelease(a.prerelease, b.prerelease);
}

function nextAtPrecision(version, precision) {
  if (precision === 1) return { major: version.major + 1, minor: 0, patch: 0, prerelease: [] };
  return { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] };
}

function expandComparator(token) {
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token);
  if (!match) throw new Error(`Unsupported comparator: ${token}`);
  const operator = match[1] ?? "=";
  const raw = match[2];
  if (raw === "*" || raw === "x" || raw === "X") return [];
  if (/[xX*]/.test(raw)) {
    const parts = raw.split(".");
    const firstWildcard = parts.findIndex((part) => /^[xX*]$/.test(part));
    if (firstWildcard === -1 || parts.slice(firstWildcard).some((part) => !/^[xX*]$/.test(part))) {
      throw new Error(`Unsupported comparator: ${token}`);
    }
    const numeric = parts.slice(0, firstWildcard).join(".");
    if (numeric === "") return [];
    return expandComparator(`${operator === "=" ? "" : operator}${numeric}`);
  }
  const version = parseVersion(raw);
  const floor = { major: version.major, minor: version.minor, patch: version.patch, prerelease: version.prerelease };
  const { precision } = version;

  switch (operator) {
    case ">=":
      return [[">=", floor]];
    case ">":
      return precision === 3 ? [[">", floor]] : [[">=", nextAtPrecision(version, precision)]];
    case "<":
      return [["<", floor]];
    case "<=":
      return precision === 3 ? [["<=", floor]] : [["<", nextAtPrecision(version, precision)]];
    case "=":
      if (precision === 3) return [["=", floor]];
      return [[">=", floor], ["<", nextAtPrecision(version, precision)]];
    case "^": {
      let upper;
      if (version.major > 0 || precision === 1) upper = { major: version.major + 1, minor: 0, patch: 0, prerelease: [] };
      else if (version.minor > 0 || precision === 2) upper = { major: 0, minor: version.minor + 1, patch: 0, prerelease: [] };
      else upper = { major: 0, minor: 0, patch: version.patch + 1, prerelease: [] };
      return [[">=", floor], ["<", upper]];
    }
    case "~": {
      const upper = precision === 1 ? nextAtPrecision(version, 1) : { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] };
      return [[">=", floor], ["<", upper]];
    }
    default:
      throw new Error(`Unsupported comparator: ${token}`);
  }
}

function satisfiesComparator(version, [operator, bound]) {
  const result = compareVersions(version, bound);
  switch (operator) {
    case ">=":
      return result >= 0;
    case ">":
      return result > 0;
    case "<=":
      return result <= 0;
    case "<":
      return result < 0;
    case "=":
      return result === 0;
    default:
      throw new Error(`Unsupported comparator operator: ${operator}`);
  }
}

export function rangeAdmitsVersion(range, version) {
  const parsed = parseVersion(version);
  return String(range)
    .split("||")
    .some((set) => {
      const trimmed = set.trim();
      if (trimmed === "") return true;
      const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
      const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : trimmed.split(/\s+/);
      return tokens.every((token) => expandComparator(token).every((comparator) => satisfiesComparator(parsed, comparator)));
    });
}

function typescriptPeerRange(lockfile) {
  return lockfile?.packages?.["node_modules/typescript-eslint"]?.peerDependencies?.typescript
    ?? lockfile?.packages?.["node_modules/@typescript-eslint/parser"]?.peerDependencies?.typescript
    ?? null;
}

export function evaluateTypeScript7Readiness({ packageManifest, lockfile, record, target = TYPESCRIPT_7_TARGET }) {
  const errors = [];
  const peerRange = typescriptPeerRange(lockfile);
  const declaredRange = packageManifest?.devDependencies?.typescript ?? null;
  const lockedVersion = lockfile?.packages?.["node_modules/typescript"]?.version ?? null;

  if (peerRange === null) errors.push("typescript-eslint peer dependency on typescript is missing from package-lock.json");
  if (declaredRange === null) errors.push("typescript must remain a declared devDependency in package.json");
  if (lockedVersion === null) errors.push("typescript is missing from package-lock.json");

  if (record?.target !== target) {
    errors.push(`readiness record target must be ${target}`);
  }
  if (record?.state !== "blocked" && record?.state !== "ready") {
    errors.push('readiness record state must be "blocked" or "ready"');
  }

  let state = "blocked";
  if (peerRange !== null) {
    const peerAdmits = rangeAdmitsVersion(peerRange, target);
    state = peerAdmits ? "compatible" : "blocked";

    if (peerAdmits) {
      if (record?.state !== "ready") {
        errors.push(`typescript-eslint peer range ${peerRange} now admits TypeScript ${target}; set the readiness record state to "ready" and run the migration spike`);
      }
    } else {
      if (record?.state === "ready") {
        errors.push(`readiness record claims TypeScript ${target} is ready but typescript-eslint peer range ${peerRange} excludes it`);
      }
      if (declaredRange !== null && rangeAdmitsVersion(declaredRange, target)) {
        errors.push(`package.json typescript range ${declaredRange} requests TypeScript ${target} while typescript-eslint peer range ${peerRange} excludes it`);
      }
    }

    if (lockedVersion !== null && !rangeAdmitsVersion(peerRange, lockedVersion)) {
      errors.push(`locked typescript ${lockedVersion} does not satisfy the typescript-eslint peer range ${peerRange}`);
    }
  }

  return { state, peerRange, declaredRange, lockedVersion, errors };
}
