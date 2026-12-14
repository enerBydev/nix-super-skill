// MCP prompts and resources shipped with every Nix Super Skill MCP server.
//
// Prompts give hosts a deterministic, user-invoked entry point (a slash
// command) into the tool-first protocol, instead of relying on the model to
// decide to load a skill. Resources expose the packaged skill documents
// read-only, so a host can attach them to a conversation without a checkout.

import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AgentProtocol, MCPPrompt, MCPResource } from "../core/agent-protocol.js";

export const NIX_WORKFLOW_PROMPT = "nix-workflow";
export const NIX_KNOWLEDGE_PROMPT = "nix-knowledge";
export const SKILL_MD_URI = "skill://nix-super-skill/SKILL.md";
export const USAGE_MD_URI = "skill://nix-super-skill/USAGE.md";

/** Package root: dist/integrations/*.js -> dist -> root, and src/integrations/*.ts -> src -> root. */
export const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Compact tool-first protocol shared by the prompts. The MCP instructions
 * carry the same rules for hosts that never show prompts, so keep this short:
 * it must steer the model without competing with the user's task.
 */
export const TOOL_FIRST_PROTOCOL = [
  "Nix work: call a Nix tool before running the nix CLI. Tools are named nix.* (nix.eval, nix.develop, nix.flake.show, nix.devenv.up, nix.knowledge.query, ...); hosts may prefix them with the server name, the suffix identifies the tool.",
  "Use the nix CLI only when no tool covers the operation or the command is interactive, and say why.",
  `Read USAGE.md (resource ${USAGE_MD_URI}) before mutating operations (nix.build, nix.run, nix.develop, nix.devenv.*, nix.nixos.*, nix.hm.switch, nix.pipeline.run); never run them speculatively.`,
  "Invalid arguments return JSON-RPC -32602 with structured issue details: fix every reported issue and retry.",
].join("\n");

export const PROMPTS: readonly MCPPrompt[] = [
  {
    name: NIX_WORKFLOW_PROMPT,
    description: "Tool-first protocol for a Nix task, with the task text as the required argument.",
    template: `${TOOL_FIRST_PROTOCOL}

Task: {{task}}`,
    arguments: [
      { name: "task", description: "The Nix task to perform", required: true },
    ],
  },
  {
    name: NIX_KNOWLEDGE_PROMPT,
    description: "Answer a Nix question with the knowledge tools and cite the sources.",
    template: `Answer this Nix question using the Nix knowledge tools: {{question}}

1. Call nix.knowledge.query with { "question": "<the question>" }; add type or limit only when it helps.
2. Use nix.option for a concrete NixOS option path and nix.search for packages when the results are not enough.
3. Cite every source you rely on (the source field of each result) and quote option or file paths exactly.
4. Report the result mode: if it is vector or lexical, say so with degradedReason instead of presenting it as hybrid.
5. If nothing matches, say so - do not invent an answer.`,
    arguments: [
      { name: "question", description: "The Nix/NixOS/devenv question to answer", required: true },
    ],
  },
];

interface SkillDocument {
  uri: string;
  name: string;
  description: string;
  /** Path relative to the package root. */
  relativePath: string;
}

const SKILL_DOCUMENTS: readonly SkillDocument[] = [
  {
    uri: SKILL_MD_URI,
    name: "SKILL.md",
    description: "Nix Super Skill quickstart: tool-first protocol, host tool naming, safety.",
    relativePath: join(".opencode", "skills", "nix-super-skill", "SKILL.md"),
  },
  {
    uri: USAGE_MD_URI,
    name: "USAGE.md",
    description: "Agent usage contract: safety classes, pipelines, errors, host integration.",
    relativePath: join(".opencode", "skill", "nix-super-skill", "USAGE.md"),
  },
];

function documentResource(document: SkillDocument, packageRoot: string): MCPResource {
  const path = join(packageRoot, document.relativePath);
  return {
    uri: document.uri,
    name: document.name,
    description: document.description,
    mimeType: "text/markdown",
    // Read-only and lazily loaded: the file is served as it is at read time,
    // and a missing packaged file is a clear error instead of empty content.
    read: async () => {
      try {
        return await readFile(path, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        const reason = error instanceof Error ? error.message : String(error);
        if (code === "ENOENT") {
          throw new Error(`Resource file not found: ${document.uri} (expected at ${path})`);
        }
        throw new Error(`Resource file unreadable: ${document.uri} (${path}): ${reason}`);
      }
    },
  };
}

export interface McpCatalogOptions {
  /** Package root containing the packaged skill documents. */
  packageRoot?: string;
}

/**
 * Registers the Nix workflow prompts and the read-only skill document
 * resources on a protocol instance. Called by every stdio MCP server at
 * startup, so prompts/list and resources/list match what can really be served.
 */
export function registerMcpCatalog(protocol: AgentProtocol, options: McpCatalogOptions = {}): void {
  const packageRoot = options.packageRoot ?? DEFAULT_PACKAGE_ROOT;
  for (const prompt of PROMPTS) protocol.registerPrompt(prompt);
  for (const document of SKILL_DOCUMENTS) protocol.registerResource(documentResource(document, packageRoot));
}
