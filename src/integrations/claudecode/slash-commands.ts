// Claude Code Slash Commands

import { toolSafety } from "../../core/tool-safety.js";

export interface SlashCommand {
  name: string;
  description: string;
  handler: string;
  params?: Record<string, { type: string; required?: boolean; description?: string }>;
}

export const CLAUDE_SLASH_COMMANDS: SlashCommand[] = [
  {
    name: "nix:eval",
    description: "Evaluate a Nix expression safely",
    handler: "nix.eval",
    params: {
      expression: { type: "string", required: true, description: "Nix expression to evaluate" },
      file: { type: "string", required: false, description: "Optional file path to evaluate" },
      strict: { type: "boolean", required: false, description: "Enable strict evaluation" },
    },
  },
  {
    name: "nix:build",
    description: "Build a Nix derivation",
    handler: "nix.build",
    params: {
      path: { type: "string", required: true, description: "Path to flake or .nix file to build" },
      outputs: { type: "array", required: false, description: "Specific outputs to build" },
      printOutPaths: { type: "boolean", required: false, description: "Print output paths" },
    },
  },
  {
    name: "nix:run",
    description: "Run a Nix package ephemerally",
    handler: "nix.run",
    params: {
      package: { type: "string", required: true, description: "Package to run" },
      args: { type: "array", required: false, description: "Arguments to pass to the package" },
    },
  },
  {
    name: "nix:search",
    description: "Search nixpkgs for packages",
    handler: "nix.search",
    params: {
      query: { type: "string", required: true, description: "Search query" },
      type: { type: "string", required: false, description: "Type: packages (only supported value)" },
      limit: { type: "number", required: false, description: "Maximum results" },
    },
  },
  {
    name: "nix:option",
    description: "Look up NixOS option definitions",
    handler: "nix.option",
    params: {
      pattern: { type: "string", required: true, description: "Option pattern to search" },
      showType: { type: "boolean", required: false, description: "Not supported: nixos-option prints full details" },
      showDescription: { type: "boolean", required: false, description: "Not supported: nixos-option prints full details" },
      showDefault: { type: "boolean", required: false, description: "Not supported: nixos-option prints full details" },
    },
  },
  {
    name: "nix:doctor",
    description: "Run Nix environment diagnostics",
    handler: "nix.doctor",
    params: {},
  },
  {
    name: "nix:flake:init",
    description: "Initialize flake from template",
    handler: "nix.flake.init",
    params: {
      template: { type: "string", required: true, description: "Template flake URL" },
      targetDir: { type: "string", required: true, description: "Target directory" },
    },
  },
  {
    name: "nix:flake:show",
    description: "Show flake outputs",
    handler: "nix.flake.show",
    params: {
      flake: { type: "string", required: true, description: "Flake reference" },
    },
  },
  {
    name: "nix:flake:check",
    description: "Check flake validity",
    handler: "nix.flake.check",
    params: {
      flake: { type: "string", required: true, description: "Flake reference" },
    },
  },
  {
    name: "nix:flake:update",
    description: "Update flake inputs",
    handler: "nix.flake.update",
    params: {
      flake: { type: "string", required: true, description: "Flake reference" },
      inputs: { type: "array", required: false, description: "Specific inputs to update" },
    },
  },
  {
    name: "nix:devenv:up",
    description: "Start devenv services",
    handler: "nix.devenv.up",
    params: {
      projectDir: { type: "string", required: true, description: "Project directory" },
      services: { type: "array", required: false, description: "Specific services to start" },
    },
  },
  {
    name: "nix:devenv:shell",
    description: "Enter devenv development shell",
    handler: "nix.devenv.shell",
    params: {
      projectDir: { type: "string", required: true, description: "Project directory" },
      command: { type: "array", required: false, description: "Command to run in shell" },
    },
  },
  {
    name: "nix:devenv:generate",
    description: "Generate devenv.yaml configuration",
    handler: "nix.devenv.generate",
    params: {
      projectDir: { type: "string", required: true, description: "Project directory" },
      language: { type: "string", required: true, description: "Programming language" },
      framework: { type: "string", required: false, description: "Framework (optional)" },
    },
  },
  {
    name: "nix:knowledge:query",
    description: "Semantic search over Nix knowledge graph",
    handler: "nix.knowledge.query",
    params: {
      question: { type: "string", required: true, description: "Natural language question" },
      type: { type: "string", required: false, description: "Filter by knowledge type" },
      limit: { type: "number", required: false, description: "Maximum results" },
    },
  },
  {
    name: "nix:pipeline:run",
    description: "Execute Nix pipeline",
    handler: "nix.pipeline.run",
    params: {
      pipeline: { type: "string", required: true, description: "Pipeline name" },
      params: { type: "object", required: true, description: "Pipeline parameters" },
    },
  },
];

export function getSlashCommand(name: string): SlashCommand | undefined {
  return CLAUDE_SLASH_COMMANDS.find((c) => c.name === name);
}

export function listSlashCommands(): SlashCommand[] {
  return CLAUDE_SLASH_COMMANDS;
}

// --- Installed command files -------------------------------------------------
// Claude Code reads <config>/commands/<name>.md and exposes it as /<name>.
// Files are generated from the catalog above so the catalog stays the single
// source of truth; the marker identifies the files this tool owns.

export const CLAUDE_MCP_SERVER = "nix-super-skill";
export const CLAUDE_COMMAND_MARKER = "<!-- nix-super-skill:managed-command -->";
// Claude Code may keep the dot in nix.eval or normalize it to nix_eval; the
// glob matches both, while still naming only this server's nix tools.
export const CLAUDE_ALLOWED_TOOLS_GLOB = "mcp__nix-super-skill__nix*";

/** Claude Code exposes MCP tools as mcp__<server>__<tool>. */
export function claudeMcpToolName(handler: string): string {
  return "mcp__" + CLAUDE_MCP_SERVER + "__" + handler;
}

/** Command names come from the file name, and ':' is not allowed there. */
export function claudeCommandFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]+/g, "-") + ".md";
}

// A double-quoted YAML scalar is valid YAML and survives ':' and '[' in values.
function yamlScalar(value: string): string {
  return JSON.stringify(value);
}

/**
 * Render one command file: frontmatter with the catalog description and the
 * parameters as an argument hint, then a body that sends Claude to the exact
 * MCP tool before the nix CLI. Read-only tools are pre-approved; mutating and
 * high-risk ones keep the normal permission prompt.
 */
export function renderClaudeCommand(command: SlashCommand): string {
  // The callable name if Claude Code normalizes the dot to an underscore.
  const flatTool = claudeMcpToolName(command.handler.replaceAll(".", "_"));
  const safety = toolSafety(command.handler);
  const params = Object.entries(command.params ?? {});
  const required = params.filter(([, schema]) => schema.required).map(([name]) => name);
  const hint = params.map(([name]) => "[" + name + "]").join(" ");

  const lines: string[] = ["---", "description: " + yamlScalar(command.description)];
  if (hint) lines.push("argument-hint: " + yamlScalar(hint));
  if (safety.level === "read-only") lines.push("allowed-tools: " + CLAUDE_ALLOWED_TOOLS_GLOB);
  lines.push(
    "---",
    "",
    CLAUDE_COMMAND_MARKER,
    "# /" + claudeCommandFileName(command.name).replace(/\.md$/, ""),
    "",
    command.description + ".",
    "",
    "Nix protocol: call the `" +
      command.handler +
      "` tool from the nix-super-skill MCP server before running the nix CLI. The host exposes it as `mcp__nix-super-skill__<tool>`; the dot may be normalized to an underscore (`" +
      flatTool +
      "`), so use the exact callable name shown by `/mcp`. If the server is unavailable (Claude Code shows it as \"Pending approval\" until this directory is trusted), say so and use the nix CLI only when it covers the operation.",
    "",
    "Arguments: $ARGUMENTS"
  );
  if (params.length > 0) {
    lines.push("", "Tool parameters (pass only what the user provides):");
    for (const [name, schema] of params) {
      lines.push("- `" + name + "` (" + schema.type + (schema.required ? ", required" : "") + "): " + (schema.description ?? ""));
    }
  }
  if (required.length > 0) {
    lines.push("", "If a required argument is missing, ask for it before calling the tool. Required: " + required.join(", ") + ".");
  }
  if (safety.level !== "read-only") {
    lines.push("", "This tool is " + safety.level + ": read USAGE.md first and never run it speculatively.");
  }
  return lines.join("\n") + "\n";
}