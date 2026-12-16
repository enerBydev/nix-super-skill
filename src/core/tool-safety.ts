// Explicit safety classification for every tool.
//
// Agents and transports need to distinguish read-only tools from ones that
// write files or change the machine. The classification lives here as a
// single source of truth, is exposed through MCP annotations and REST
// authorization, and is covered by tests that enumerate the real tool
// factories so a newly added tool cannot silently stay unclassified.

export type ToolSafetyLevel = "read-only" | "mutating" | "high-risk";

export type ToolAccessLevel = "read-only" | "read-write" | "admin";

export interface ToolSafety {
  level: ToolSafetyLevel;
  /** Short reason, used by documentation and annotations. */
  summary: string;
  /** Whether the tool needs an explicit configuration target before it can act. */
  requiresExplicitTarget?: boolean;
}

export const TOOL_SAFETY: Readonly<Record<string, ToolSafety>> = Object.freeze({
  "nix.eval": { level: "read-only", summary: "Evaluates an expression; no project or machine state is written" },
  "nix.build": { level: "mutating", summary: "Builds a derivation, writes store paths and a result symlink" },
  "nix.run": { level: "high-risk", summary: "Executes an arbitrary package" },
  "nix.develop": { level: "high-risk", summary: "Runs arbitrary commands inside a flake devShell" },
  "nix.search": { level: "read-only", summary: "Searches nixpkgs" },
  "nix.option": { level: "read-only", summary: "Reads NixOS option metadata" },
  "nix.doctor": { level: "read-only", summary: "Runs environment diagnostics" },
  "nix.flake.init": { level: "mutating", summary: "Writes a project skeleton into a target directory" },
  "nix.flake.show": { level: "read-only", summary: "Reads flake outputs" },
  "nix.flake.check": { level: "read-only", summary: "Evaluates and builds flake checks; no project files change" },
  "nix.flake.update": { level: "mutating", summary: "Rewrites flake inputs and flake.lock" },
  "nix.flake.lock": { level: "mutating", summary: "Rewrites flake.lock" },
  "nix.flake.template": { level: "read-only", summary: "Lists or describes templates; create only returns guidance" },
  "nix.devenv.up": { level: "high-risk", summary: "Starts project processes and services" },
  "nix.devenv.shell": { level: "high-risk", summary: "Enters a shell and can execute arbitrary commands" },
  "nix.devenv.generate": { level: "mutating", summary: "Writes devenv.yaml" },
  "nix.devenv.validate": { level: "read-only", summary: "Reads and validates devenv.yaml" },
  "nix.devenv.export": { level: "mutating", summary: "Writes an exported devenv configuration" },
  "nix.direnv.generate": { level: "mutating", summary: "Writes .envrc when write is true; without it only returns content" },
  "nix.direnv.status": { level: "read-only", summary: "Reads direnv availability, .envrc presence and trust state without executing it" },
  "nix.nixos.rebuild": {
    level: "high-risk",
    summary: "Rebuilds, activates or boots the system configuration",
    requiresExplicitTarget: true,
  },
  "nix.nixos.option": { level: "read-only", summary: "Reads NixOS option definitions" },
  "nix.nixos.module.gen": { level: "mutating", summary: "Writes a generated module file" },
  "nix.nixos.hardware": { level: "mutating", summary: "Writes a hardware configuration file" },
  "nix.nixos.test": { level: "high-risk", summary: "Builds a VM or activates a test configuration" },
  "nix.hm.switch": {
    level: "high-risk",
    summary: "Activates a Home Manager configuration",
    requiresExplicitTarget: true,
  },
  "nix.hm.generate": { level: "mutating", summary: "Writes home.nix" },
  "nix.hm.news": { level: "read-only", summary: "Reads Home Manager news" },
  "nix.knowledge.query": { level: "read-only", summary: "Queries the knowledge index" },
  "nix.knowledge.graph": { level: "read-only", summary: "Traverses the knowledge graph" },
  "nix.knowledge.example": { level: "read-only", summary: "Finds mined examples" },
  "nix.pipeline.run": {
    level: "high-risk",
    summary: "Runs composed pipeline steps, which may include system activation; the REST gate cannot inspect steps",
  },
  "nix.pipeline.list": { level: "read-only", summary: "Lists pipelines" },
  "nix.gc": { level: "high-risk", summary: "Deletes store paths during garbage collection" },
});

const UNCLASSIFIED: ToolSafety = {
  level: "mutating",
  summary: "Unclassified tool; treated as mutating by default",
};

export function toolSafety(name: string): ToolSafety {
  return TOOL_SAFETY[name] ?? UNCLASSIFIED;
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
}

export function toolAnnotations(name: string): ToolAnnotations {
  const safety = toolSafety(name);
  // MCP defines destructiveHint: false as "additive updates only". Every
  // non-read-only tool here can overwrite files or system state (and a
  // composite like pipeline.run can reach anything), so only read-only tools
  // are annotated as non-destructive.
  return {
    readOnlyHint: safety.level === "read-only",
    destructiveHint: safety.level !== "read-only",
  };
}

export function isToolAllowed(name: string, access: ToolAccessLevel): boolean {
  if (access === "admin") return true;
  const { level } = toolSafety(name);
  if (access === "read-only") return level === "read-only";
  return level !== "high-risk";
}
