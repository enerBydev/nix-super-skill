import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { NixExecutor } from "../../../src/core/nix-executor.js";
import { register } from "../../../src/core/metrics.js";
import type { KnowledgeGraph } from "../../../src/core/knowledge-graph.js";
import { PipelineEngine } from "../../../src/core/pipeline-engine.js";
import {
  hooks,
  onErrorHook,
  postToolHook,
  preToolHook,
} from "../../../src/integrations/opencode/opencode-hooks.js";
import {
  createOpenCodeTools,
  postToolHook as postToolLogHook,
  preToolHook as preToolLogHook,
} from "../../../src/integrations/opencode/opencode-tools.js";
import { createGenericIntegration } from "../../../src/integrations/generic/index.js";
import { GenericMCPServer } from "../../../src/integrations/generic/mcp-server.js";
import { RestAPI } from "../../../src/integrations/generic/rest-api.js";
import { successResult } from "../../../src/core/types.js";

async function metricValue(
  metricName: string,
  labels: Record<string, string>,
): Promise<number> {
  const metrics = await register.getMetricsAsJSON();
  for (const metric of metrics) {
    for (const value of metric.values) {
      const name = value.metricName ?? metric.name;
      if (name !== metricName) continue;
      if (!Object.entries(labels).every(([key, expected]) => value.labels[key] === expected)) continue;
      return typeof value.value === "number" ? value.value : Number(value.value);
    }
  }
  return 0;
}

describe("OpenCode tool hooks", () => {
  it("exports the hook handlers under their public names", () => {
    expect(hooks).toEqual({ preTool: preToolHook, postTool: postToolHook, onError: onErrorHook });
  });

  it("records a successful call and its duration after pre/post hooks", async () => {
    const tool = "hook.success";
    const callsBefore = await metricValue("nix_super_skill_tool_calls_total", { tool, status: "success" });
    const durationsBefore = await metricValue("nix_super_skill_tool_duration_seconds_count", { tool });

    await preToolHook(tool, { value: 1 });
    await postToolHook(tool, { value: 1 }, { success: true });

    expect(await metricValue("nix_super_skill_tool_calls_total", { tool, status: "success" })).toBe(callsBefore + 1);
    expect(await metricValue("nix_super_skill_tool_duration_seconds_count", { tool })).toBe(durationsBefore + 1);
  });

  it("records failures from post hooks and error hooks", async () => {
    const postTool = "hook.post-failure";
    const errorTool = "hook.error";
    const postBefore = await metricValue("nix_super_skill_tool_calls_total", { tool: postTool, status: "failure" });
    const errorBefore = await metricValue("nix_super_skill_tool_calls_total", { tool: errorTool, status: "failure" });
    const durationsBefore = await metricValue("nix_super_skill_tool_duration_seconds_count", { tool: postTool });

    await postToolHook(postTool, {}, { success: false });
    await onErrorHook(errorTool, {}, new Error("tool exploded"));

    expect(await metricValue("nix_super_skill_tool_calls_total", { tool: postTool, status: "failure" })).toBe(postBefore + 1);
    expect(await metricValue("nix_super_skill_tool_calls_total", { tool: errorTool, status: "failure" })).toBe(errorBefore + 1);
    expect(await metricValue("nix_super_skill_tool_duration_seconds_count", { tool: postTool })).toBe(durationsBefore + 1);
  });

  it("tolerates a post hook without a matching pre hook", async () => {
    const tool = "hook.no-pre";
    const durationsBefore = await metricValue("nix_super_skill_tool_duration_seconds_count", { tool });
    await postToolHook(tool, {}, undefined);
    expect(await metricValue("nix_super_skill_tool_duration_seconds_count", { tool })).toBe(durationsBefore + 1);
  });
});

function createRegisteredTools() {
  const executor = new NixExecutor({
    nixBinary: "nix",
    experimentalFeatures: [],
    sandbox: true,
    maxBuildTime: 1000,
  });
  const knowledgeGraph = {
    query: vi.fn().mockResolvedValue(successResult({ results: [] })),
    graph: vi.fn().mockResolvedValue(successResult([])),
    findExamples: vi.fn().mockResolvedValue(successResult([])),
  } as unknown as KnowledgeGraph;
  const pipelineEngine = new PipelineEngine(undefined, []);
  return createOpenCodeTools(executor, knowledgeGraph, pipelineEngine);
}

describe("OpenCode tool factory", () => {
  it("registers every skill tool with a unique name and executable handler", () => {
    const tools = createRegisteredTools();

    expect(tools.length).toBe(32);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining([
      "nix.eval",
      "nix.flake.template",
      "nix.devenv.up",
      "nix.nixos.rebuild",
      "nix.hm.news",
      "nix.knowledge.query",
      "nix.pipeline.run",
    ]));
    for (const tool of tools) {
      expect(tool.description.length).toBeGreaterThan(0);
      expect(typeof tool.execute).toBe("function");
      expect(tool.parameters).toMatchObject({ type: "object" });
    }
  });

  it("keeps the packaged skill manifest in sync with the registered tools", () => {
    const manifest = parse(readFileSync(".opencode/skill/nix-super-skill/skill.yaml", "utf8")) as {
      tools: string[];
    };
    const registered = createRegisteredTools().map((tool) => tool.name).sort();
    const declared = [...manifest.tools].sort();

    // Pin both counts so adding a tool must deliberately update the registry,
    // the packaged manifest and this number together.
    expect(registered.length).toBe(32);
    expect(declared.length).toBe(32);
    // Sorted-array equality fails in both directions: a tool registered but
    // not declared, and a tool declared but not registered.
    expect(declared).toEqual(registered);
  });

  it("logs pre and post tool activity", async () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
    try {
      await preToolLogHook("nix.eval", { expression: "1 + 1" });
      await postToolLogHook("nix.eval", { expression: "1 + 1" }, { success: true });
      expect(debug).toHaveBeenNthCalledWith(1, "[nix] Pre-tool: nix.eval");
      expect(debug).toHaveBeenNthCalledWith(2, "[nix] Post-tool: nix.eval", { success: true });
    } finally {
      debug.mockRestore();
    }
  });
});

describe("generic integration factory", () => {
  it("wires an MCP server and REST API around the provided tools", () => {
    const integration = createGenericIntegration([]);
    expect(integration.mcpServer).toBeInstanceOf(GenericMCPServer);
    expect(integration.restApi).toBeInstanceOf(RestAPI);
  });
});
