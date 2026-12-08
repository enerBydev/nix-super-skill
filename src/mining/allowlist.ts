const allowedExtensions = new Set([
  ".md", ".mdx", ".nix", ".rs", ".py", ".ts", ".tsx", ".js", ".jsx",
  ".json", ".yaml", ".yml", ".toml", ".txt",
]);

const secretPatterns: Array<{ name: string; pattern: RegExp }> = [
  { name: "private key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: "AWS access key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "Slack token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "OpenAI-style key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "credential assignment", pattern: /\b(?:api[_-]?key|token|secret|password)\s*[:=]\s*["']?[A-Za-z0-9_./+-]{16,}/i },
];

export function validateSourceUrl(url: string): string[] {
  const errors: string[] = [];
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return ["source URL is not valid"];
  }
  if (parsed.protocol !== "https:") errors.push("source URL must use https");
  if (parsed.username || parsed.password) errors.push("source URL must not contain credentials");
  return errors;
}

export function validateSourcePath(path: string, size: number, maxBytes = 256 * 1024): string[] {
  const errors: string[] = [];
  if (path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) {
    errors.push(`unsafe source path: ${path}`);
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === ".git" || segment.startsWith(".git/"))) {
    errors.push(`source path exposes git internals: ${path}`);
  }
  const dot = path.lastIndexOf(".");
  const extension = dot >= 0 ? path.slice(dot).toLowerCase() : "";
  if (!allowedExtensions.has(extension)) errors.push(`unsupported source extension: ${extension || "(none)"}`);
  if (!Number.isInteger(size) || size < 0 || size > maxBytes) errors.push(`source file exceeds ${maxBytes} bytes: ${path}`);
  return errors;
}

export function findSecretLikeContent(content: string): string[] {
  return secretPatterns.filter(({ pattern }) => pattern.test(content)).map(({ name }) => name);
}

export function validateSourceFile(options: {
  path: string;
  size: number;
  content: string;
  maxBytes?: number;
}): string[] {
  return [
    ...validateSourcePath(options.path, options.size, options.maxBytes),
    ...findSecretLikeContent(options.content).map((name) => `possible ${name} in ${options.path}`),
  ];
}
