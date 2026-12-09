// Classification and provenance helpers for mined example documents.
//
// A mined GitHub document is only an "example" when it carries actual code:
// code files always qualify, prose files qualify only when they contain a
// fenced code block. Everything else stays a searchable pattern item.

const proseExtensions = new Set([".md", ".mdx", ".txt"]);

const languageByExtension: Record<string, string> = {
  ".md": "Markdown",
  ".mdx": "Markdown",
  ".txt": "Text",
  ".nix": "Nix",
  ".rs": "Rust",
  ".py": "Python",
  ".ts": "TypeScript",
  ".tsx": "TypeScript",
  ".js": "JavaScript",
  ".jsx": "JavaScript",
  ".go": "Go",
  ".hs": "Haskell",
  ".rb": "Ruby",
  ".sh": "Shell",
  ".json": "JSON",
  ".yaml": "YAML",
  ".yml": "YAML",
  ".toml": "TOML",
  ".sql": "SQL",
  ".lua": "Lua",
  ".c": "C",
  ".h": "C",
  ".cpp": "C++",
  ".java": "Java",
};

function extensionOf(path: string | undefined): string {
  if (!path) return "";
  const dot = path.lastIndexOf(".");
  return dot >= 0 ? path.slice(dot).toLowerCase() : "";
}

export function languageForPath(path: string | undefined): string | undefined {
  return languageByExtension[extensionOf(path)];
}

/** True when the text contains a non-empty fenced code block. */
export function hasFencedCode(text: string): boolean {
  let open: { marker: string; line: number } | undefined;
  for (const [index, line] of text.split("\n").entries()) {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!match) continue;
    const marker = match[1]!;
    if (!open) {
      open = { marker, line: index };
      continue;
    }
    if (marker[0] === open.marker[0] && marker.length >= open.marker.length) {
      if (index > open.line + 1) return true;
      open = undefined;
    }
  }
  return false;
}

export function isExampleContent(path: string | undefined, text: string): boolean {
  const extension = extensionOf(path);
  if (extension && !proseExtensions.has(extension)) return true;
  return hasFencedCode(text);
}

/** Repository-relative path for a GitHub source, from explicit or derived provenance. */
export function sourcePath(provenance: {
  path?: string;
  sourceIdentity?: string;
  sourceUrl?: string;
}): string | undefined {
  if (provenance.path) return provenance.path;

  const identity = provenance.sourceIdentity;
  if (identity?.startsWith("github:")) {
    const parts = identity.slice("github:".length).split("/");
    if (parts.length > 2) return parts.slice(2).join("/");
  }

  try {
    const url = new URL(provenance.sourceUrl ?? "");
    const match = /^\/[^/]+\/[^/]+\/(?:blob|tree)\/[^/]+\/(.+)$/.exec(url.pathname);
    if (match) return decodeURIComponent(match[1]!);
  } catch {
    // Not a valid URL: no path can be derived.
  }
  return undefined;
}

/** Repository root URL for a GitHub source, from explicit or derived provenance. */
export function githubRepositoryUrl(provenance: {
  sourceIdentity?: string;
  sourceUrl?: string;
}): string | undefined {
  const identity = provenance.sourceIdentity;
  if (identity?.startsWith("github:")) {
    const [owner, repo] = identity.slice("github:".length).split("/");
    if (owner && repo) return `https://github.com/${owner}/${repo}`;
  }

  try {
    const url = new URL(provenance.sourceUrl ?? "");
    if (url.hostname === "github.com") {
      const [owner, repo] = url.pathname.split("/").filter(Boolean);
      if (owner && repo) return `https://github.com/${owner}/${repo}`;
    }
  } catch {
    // Not a valid URL: no repository can be derived.
  }
  return undefined;
}
