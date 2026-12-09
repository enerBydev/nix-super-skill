// Custom error classes for structured error handling

export class NixError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly stdout?: string,
    public readonly stderr?: string,
    public readonly exitCode?: number
  ) {
    super(message);
    this.name = "NixError";
  }
}

export class NixTimeoutError extends NixError {
  constructor(command: string, timeoutMs: number) {
    super(`Nix command timed out after ${timeoutMs}ms: ${command}`, "TIMEOUT");
    this.name = "NixTimeoutError";
  }
}

export class NixSandboxError extends NixError {
  constructor(message: string) {
    super(message, "SANDBOX_ERROR");
    this.name = "NixSandboxError";
  }
}

export class NixNotFoundError extends NixError {
  constructor(binary: string) {
    super(`Nix binary not found: ${binary}`, "NIX_NOT_FOUND");
    this.name = "NixNotFoundError";
  }
}

export class FlakeError extends NixError {
  constructor(message: string, public readonly flakePath: string) {
    super(message, "FLAKE_ERROR");
    this.name = "FlakeError";
  }
}

export class KnowledgeGraphError extends Error {
  constructor(message: string, public readonly operation: string) {
    super(message);
    this.name = "KnowledgeGraphError";
  }
}

export class GraphQueryUnsupportedError extends Error {
  constructor() {
    super(
      "GraphDB.query() does not support raw Cypher: the SQLite graph backend exposes typed methods (expand, findExamples, traceOption) instead"
    );
    this.name = "GraphQueryUnsupportedError";
  }
}

export class PipelineError extends Error {
  constructor(message: string, public readonly stepId: string, public readonly pipeline: string) {
    super(message);
    this.name = "PipelineError";
  }
}

export class ConfigError extends Error {
  constructor(message: string, public readonly field: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class UpdaterError extends Error {
  constructor(message: string, public readonly updater: string, public readonly recoverable: boolean = true) {
    super(message);
    this.name = "UpdaterError";
  }
}