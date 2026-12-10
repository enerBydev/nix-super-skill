// Claude Code Slash Commands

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