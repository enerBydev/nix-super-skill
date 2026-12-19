// Shared TypeScript interfaces for the entire skill

export interface NixConfig {
  nixBinary: string;
  experimentalFeatures: string[];
  sandbox: boolean;
  maxBuildTime: number; // ms
  nixpkgsPath?: string;
  // Run commands through `direnv exec <dir>` when <dir>/.envrc exists.
  direnvExec?: boolean;
}

export interface ToolResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  metadata?: Record<string, unknown>;
}

export interface NixEvalOptions {
  expression?: string;
  file?: string;
  args?: Record<string, string>;
  strict?: boolean;
  json?: boolean;
  /** Per-call timeout in ms (1000-3600000); defaults to nix.maxBuildTime. */
  timeoutMs?: number;
}

export interface NixBuildOptions {
  path: string;
  outputs?: string[];
  noLink?: boolean;
  printOutPaths?: boolean;
}

export interface NixDevelopOptions {
  flake: string;
  command: string[];
  system?: string;
  timeoutMs?: number;
}

export interface NixSearchOptions {
  query: string;
  type?: "packages" | "options" | "modules";
  limit?: number;
}

export interface NixOptionOptions {
  pattern: string;
  exact?: boolean;
  showType?: boolean;
  showDescription?: boolean;
  showDefault?: boolean;
  showExample?: boolean;
}

export interface FlakeInitOptions {
  template: string; // github:user/repo#template
  targetDir: string;
  overwrite?: boolean;
}

export interface FlakeShowOptions {
  flake: string;
  json?: boolean;
}

export interface FlakeCheckOptions {
  flake: string;
  allSystems?: boolean;
  keepGoing?: boolean;
}

export interface DevenvUpOptions {
  projectDir: string;
  detached?: boolean;
  services?: string[];
}

export interface DevenvGenerateOptions {
  projectDir: string;
  language: string;
  framework?: string;
  services?: string[];
}

export interface KnowledgeQueryOptions {
  question: string;
  type?: "option" | "package" | "module" | "example" | "pattern";
  context?: Record<string, unknown>;
  limit?: number;
}

export interface KnowledgeGraphOptions {
  nodeId: string;
  depth?: number;
  relations?: string[];
}

export interface PipelineRunOptions {
  pipeline: string;
  params: Record<string, unknown>;
  dryRun?: boolean;
}

export interface HealthCheck {
  status: "healthy" | "degraded" | "unhealthy";
  checks: Record<string, ComponentHealth>;
  version: string;
  uptime: number;
}

export interface ComponentHealth {
  status: "ok" | "warning" | "error";
  latencyMs?: number;
  lastCheck: string;
  details?: string;
}

export interface KnowledgeResult {
  results: KnowledgeItem[];
  query: string;
  tookMs: number;
  /**
   * How the results were ranked: "hybrid" when graph expansion contributed,
   * "vector" for embedding similarity only, "lexical" when the embedding model
   * was unavailable and keyword search was used instead (never reported as
   * hybrid).
   */
  mode?: "vector" | "hybrid" | "lexical";
  /**
   * Why the result is weaker than a full hybrid query: "embedding_unavailable"
   * (lexical fallback), "graph_unavailable", or "no_graph_matches".
   */
  degradedReason?: string;
  /** The underlying error message for degradedReason "embedding_unavailable". */
  degradedDetail?: string;
}

export interface KnowledgeItem {
  id: string;
  type: "option" | "package" | "module" | "example" | "pattern";
  title: string;
  content: string;
  source: string;
  score: number;
  metadata: Record<string, unknown>;
}

export interface PipelineResult {
  success: boolean;
  outputs: Record<string, unknown>;
  steps: PipelineStepResult[];
  tookMs: number;
  /** Present and true when the result is a plan and no tool was executed. */
  dryRun?: boolean;
}

export interface PipelineStepResult {
  id: string;
  tool: string;
  success: boolean;
  output?: unknown;
  error?: string;
  tookMs: number;
  /** Present and true when the step was only planned, never executed. */
  dryRun?: boolean;
}

export interface Tool {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: boolean;
  };
  execute: (params: Record<string, unknown>) => Promise<ToolResult>;
}

// Helper function to create ToolResult with proper defaults
export function createToolResult<T>(success: boolean, data?: T, error?: string, metadata?: Record<string, unknown>): ToolResult<T> {
  return { success, data, error, metadata };
}

export function successResult<T>(data: T, metadata?: Record<string, unknown>): ToolResult<T> {
  return { success: true, data, metadata };
}

export function errorResult(error: string, metadata?: Record<string, unknown>): ToolResult<never> {
  return { success: false, error, metadata };
}