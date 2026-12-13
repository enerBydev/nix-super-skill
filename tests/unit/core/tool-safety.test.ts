import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { AgentProtocol } from "../../../src/core/agent-protocol.js";
import { successResult, Tool } from "../../../src/core/types.js";
import {
  TOOL_SAFETY,
  isToolAllowed,
  toolAnnotations,
  toolSafety,
} from "../../../src/core/tool-safety.js";
import { RestAPI } from "../../../src/integrations/generic/rest-api.js";

const manifest = parse(readFileSync(".opencode/skill/nix-super-skill/skill.yaml", "utf8")) as {
  tools: string[];
};

// Tools that exist in the codebase but are not part of the packaged manifest.
const EXTRA_TOOLS = ["nix.flake.lock", "nix.gc"];

function namedTool(name: string): Tool {
  return {
    name,
    description: name,
    parameters: { type: "object", properties: {}, required: [], additionalProperties: false },
    execute: async () => successResult(null),
  };
}

describe("tool safety classification", () => {
  it("classifies every tool in the packaged manifest", () => {
    expect(manifest.tools.length).toBe(30);
    for (const name of manifest.tools) {
      expect(TOOL_SAFETY[name], `missing classification for ${name}`).toBeDefined();
      expect(["read-only", "mutating", "high-risk"]).toContain(toolSafety(name).level);
      expect(toolSafety(name).summary.length).toBeGreaterThan(0);
    }
  });

  it("classifies tools exported outside the manifest", () => {
    for (const name of EXTRA_TOOLS) expect(TOOL_SAFETY[name], name).toBeDefined();
  });

  it("has no stale entries", () => {
    const known = new Set([...manifest.tools, ...EXTRA_TOOLS]);
    expect(Object.keys(TOOL_SAFETY).filter((name) => !known.has(name))).toEqual([]);
  });

  it("pins the contract for representative tools", () => {
    expect(toolSafety("nix.eval").level).toBe("read-only");
    expect(toolSafety("nix.search").level).toBe("read-only");
    expect(toolSafety("nix.pipeline.list").level).toBe("read-only");
    expect(toolSafety("nix.build").level).toBe("mutating");
    expect(toolSafety("nix.hm.generate").level).toBe("mutating");
    expect(toolSafety("nix.run").level).toBe("high-risk");
    expect(toolSafety("nix.develop").level).toBe("high-risk");
    expect(toolSafety("nix.hm.switch").level).toBe("high-risk");
    // A pipeline can reach any step tool, including system activation.
    expect(toolSafety("nix.pipeline.run").level).toBe("high-risk");
    expect(toolSafety("nix.nixos.rebuild")).toMatchObject({
      level: "high-risk",
      requiresExplicitTarget: true,
    });
  });

  it("treats unknown tools as mutating by default", () => {
    expect(toolSafety("custom.tool")).toMatchObject({ level: "mutating" });
    expect(toolAnnotations("custom.tool")).toEqual({ readOnlyHint: false, destructiveHint: true });
  });

  it("exposes read-only and destructive hints through MCP tool listings", () => {
    const protocol = new AgentProtocol([
      namedTool("nix.eval"),
      namedTool("nix.hm.generate"),
      namedTool("nix.nixos.rebuild"),
    ]);
    const listed = protocol.listTools();
    expect(listed.find((tool) => tool.name === "nix.eval")?.annotations)
      .toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(listed.find((tool) => tool.name === "nix.hm.generate")?.annotations)
      .toEqual({ readOnlyHint: false, destructiveHint: true });
    expect(listed.find((tool) => tool.name === "nix.nixos.rebuild")?.annotations)
      .toEqual({ readOnlyHint: false, destructiveHint: true });
  });

  it("authorizes tools by access level", () => {
    expect(isToolAllowed("nix.eval", "read-only")).toBe(true);
    expect(isToolAllowed("nix.build", "read-only")).toBe(false);
    expect(isToolAllowed("nix.build", "read-write")).toBe(true);
    expect(isToolAllowed("nix.nixos.rebuild", "read-write")).toBe(false);
    expect(isToolAllowed("nix.nixos.rebuild", "admin")).toBe(true);
    expect(isToolAllowed("nix.pipeline.run", "read-only")).toBe(false);
    expect(isToolAllowed("nix.pipeline.run", "read-write")).toBe(false);
    expect(isToolAllowed("nix.pipeline.run", "admin")).toBe(true);
  });
});

describe("REST tool access uses the classification", () => {
  const running: RestAPI[] = [];

  afterEach(async () => {
    await Promise.all(running.splice(0).map((server) => server.stop()));
  });

  async function start(access: "read-only" | "read-write" | "admin"): Promise<string> {
    const server = new RestAPI(
      [
        namedTool("nix.eval"),
        namedTool("nix.build"),
        namedTool("nix.run"),
        namedTool("nix.pipeline.run"),
        namedTool("custom.tool"),
      ],
      { port: 0, toolAccess: access },
    );
    running.push(server);
    return server.start();
  }

  async function listed(address: string): Promise<string[]> {
    const body = await (await fetch(`${address}/tools`)).json() as { tools: Array<{ name: string }> };
    return body.tools.map((tool) => tool.name);
  }

  it("lists only read-only tools in read-only mode", async () => {
    expect(await listed(await start("read-only"))).toEqual(["nix.eval"]);
  });

  it("hides high-risk tools, including composite pipelines, in read-write mode", async () => {
    expect(await listed(await start("read-write"))).toEqual(["nix.eval", "nix.build", "custom.tool"]);
  });

  it("lists everything in admin mode", async () => {
    expect(await listed(await start("admin")))
      .toEqual(["nix.eval", "nix.build", "nix.run", "nix.pipeline.run", "custom.tool"]);
  });
});
