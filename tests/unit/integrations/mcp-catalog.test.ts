import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AgentProtocol } from "../../../src/core/agent-protocol.js";
import {
  NIX_KNOWLEDGE_PROMPT,
  NIX_WORKFLOW_PROMPT,
  SKILL_MD_URI,
  USAGE_MD_URI,
  registerMcpCatalog,
} from "../../../src/integrations/mcp-catalog.js";

const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const tempDirs: string[] = [];

function emptyPackageRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mcp-catalog-"));
  tempDirs.push(dir);
  return dir;
}

function catalogProtocol(packageRoot?: string): AgentProtocol {
  const protocol = new AgentProtocol();
  registerMcpCatalog(protocol, packageRoot === undefined ? {} : { packageRoot });
  return protocol;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("MCP catalog registration", () => {
  it("registers the workflow and knowledge prompts with their arguments", () => {
    const prompts = catalogProtocol().listPrompts();
    expect(prompts.map((prompt) => prompt.name)).toEqual([NIX_WORKFLOW_PROMPT, NIX_KNOWLEDGE_PROMPT]);
    // prompts/list carries metadata only; the template is rendered by prompts/get.
    expect(prompts[0]).not.toHaveProperty("template");
    expect(prompts[0]?.arguments).toEqual([
      { name: "task", description: "The Nix task to perform", required: true },
    ]);
    expect(prompts[1]?.arguments).toEqual([
      { name: "question", description: "The Nix/NixOS/devenv question to answer", required: true },
    ]);
  });

  it("renders the tool-first protocol together with the task", async () => {
    const { messages } = await catalogProtocol().getPrompt(NIX_WORKFLOW_PROMPT, { task: "evaluate 1 + 1" });
    const text = messages[0]?.content.text ?? "";
    expect(messages[0]?.role).toBe("user");
    expect(text).toContain("call a Nix tool before running the nix CLI");
    expect(text).toContain("before mutating operations");
    expect(text).toContain(USAGE_MD_URI);
    expect(text).toContain("Task: evaluate 1 + 1");
  });

  it("renders the knowledge prompt with query and citation guidance", async () => {
    const { messages } = await catalogProtocol().getPrompt(NIX_KNOWLEDGE_PROMPT, {
      question: "how to enable postgresql",
    });
    const text = messages[0]?.content.text ?? "";
    expect(text).toContain("nix.knowledge.query");
    expect(text).toContain("how to enable postgresql");
    expect(text).toContain("Cite every source");
    expect(text).toContain("degradedReason");
  });

  it("rejects prompts with missing required arguments or unknown names", async () => {
    const protocol = catalogProtocol();
    await expect(protocol.getPrompt(NIX_WORKFLOW_PROMPT)).rejects.toThrow("Missing prompt argument: task");
    await expect(protocol.getPrompt(NIX_KNOWLEDGE_PROMPT, {})).rejects.toThrow("Missing prompt argument: question");
    await expect(protocol.getPrompt("missing", { task: "x" })).rejects.toThrow("Prompt not found: missing");
  });

  it("lists the skill documents as markdown resources", () => {
    const resources = catalogProtocol().listResources();
    expect(resources.map((resource) => resource.uri)).toEqual([SKILL_MD_URI, USAGE_MD_URI]);
    for (const resource of resources) {
      expect(resource.mimeType).toBe("text/markdown");
      expect(resource.text).toBeUndefined();
      expect(typeof resource.read).toBe("function");
    }
  });

  it("serves the packaged SKILL.md and USAGE.md contents", async () => {
    const protocol = catalogProtocol();
    const skill = await protocol.readResource(SKILL_MD_URI);
    expect(skill.contents[0]?.text).toBe(
      readFileSync(join(root, ".opencode", "skills", "nix-super-skill", "SKILL.md"), "utf8")
    );
    const usage = await protocol.readResource(USAGE_MD_URI);
    expect(usage.contents[0]?.text).toBe(
      readFileSync(join(root, ".opencode", "skill", "nix-super-skill", "USAGE.md"), "utf8")
    );
  });

  it("reports a clear error when a packaged file is missing", async () => {
    const protocol = catalogProtocol(emptyPackageRoot());
    await expect(protocol.readResource(SKILL_MD_URI)).rejects.toThrow(
      /Resource file not found: skill:\/\/nix-super-skill\/SKILL\.md \(expected at .*SKILL\.md\)/
    );
    await expect(protocol.readResource(USAGE_MD_URI)).rejects.toThrow(/Resource file not found: .*USAGE\.md/);
  });

  it("rejects unknown resource URIs", async () => {
    await expect(catalogProtocol().readResource("skill://nix-super-skill/missing.md")).rejects.toThrow(
      "Resource not found: skill://nix-super-skill/missing.md"
    );
  });
});
