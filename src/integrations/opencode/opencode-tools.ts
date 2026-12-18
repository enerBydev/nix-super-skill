// OpenCode tools namespace registration

import { Tool } from "../../core/types.js";
import { NixExecutor } from "../../core/nix-executor.js";
import { KnowledgeGraph } from "../../core/knowledge-graph.js";
import { PipelineEngine } from "../../core/pipeline-engine.js";

// Import tool creators
import { createNixEvalTool } from "../../skills/nix-core/tools/nix-eval.js";
import { createNixBuildTool } from "../../skills/nix-core/tools/nix-build.js";
import { createNixRunTool } from "../../skills/nix-core/tools/nix-run.js";
import { createNixDevelopTool } from "../../skills/nix-core/tools/nix-develop.js";
import { createNixSearchTool } from "../../skills/nix-core/tools/nix-search.js";
import { createNixOptionTool } from "../../skills/nix-core/tools/nix-option.js";
import { createNixDoctorTool } from "../../skills/nix-core/tools/nix-doctor.js";
import { createFlakeInitTool } from "../../skills/nix-flakes/tools/flake-init.js";
import { createFlakeShowTool } from "../../skills/nix-flakes/tools/flake-show.js";
import { createFlakeCheckTool } from "../../skills/nix-flakes/tools/flake-check.js";
import { createFlakeUpdateTool } from "../../skills/nix-flakes/tools/flake-update.js";
import { createFlakeTemplateTool } from "../../skills/nix-flakes/tools/flake-template.js";
import { createDevenvUpTool } from "../../skills/nix-devenv/tools/devenv-up.js";
import { createDevenvShellTool } from "../../skills/nix-devenv/tools/devenv-shell.js";
import { createDevenvGenerateTool } from "../../skills/nix-devenv/tools/devenv-generate.js";
import { createDevenvValidateTool } from "../../skills/nix-devenv/tools/devenv-validate.js";
import { createDevenvExportTool } from "../../skills/nix-devenv/tools/devenv-export.js";
import { createDirenvGenerateTool } from "../../skills/nix-devenv/tools/direnv-generate.js";
import { createDirenvStatusTool } from "../../skills/nix-devenv/tools/direnv-status.js";
import { createKnowledgeQueryTool, KnowledgeQueryToolOptions } from "../../skills/nix-knowledge/tools/knowledge-query.js";
import { createKnowledgeGraphTool } from "../../skills/nix-knowledge/tools/knowledge-graph.js";
import { createKnowledgeExamplesTool } from "../../skills/nix-knowledge/tools/knowledge-examples.js";
import { createPipelineRunTool } from "../../skills/nix-pipeline/tools/pipeline-run.js";
import { createPipelineListTool } from "../../skills/nix-pipeline/tools/pipeline-list.js";
import { createNixosRebuildTool } from "../../skills/nix-nixos/tools/nixos-rebuild.js";
import { createNixosOptionTool } from "../../skills/nix-nixos/tools/nixos-option.js";
import { createNixosModuleGenTool } from "../../skills/nix-nixos/tools/nixos-module-gen.js";
import { createNixosHardwareTool } from "../../skills/nix-nixos/tools/nixos-hardware.js";
import { createNixosTestTool } from "../../skills/nix-nixos/tools/nixos-test.js";
import { createHmSwitchTool } from "../../skills/nix-home-manager/tools/hm-switch.js";
import { createHmGenerateTool } from "../../skills/nix-home-manager/tools/hm-generate.js";
import { createHmNewsTool } from "../../skills/nix-home-manager/tools/hm-news.js";

export function createOpenCodeTools(
  executor: NixExecutor,
  knowledgeGraph: KnowledgeGraph,
  pipelineEngine: PipelineEngine,
  knowledgeOptions: KnowledgeQueryToolOptions = {}
): Tool[] {
  return [
    // Core Nix tools
    createNixEvalTool(executor),
    createNixBuildTool(executor),
    createNixRunTool(executor),
    createNixDevelopTool(executor),
    createNixSearchTool(executor),
    createNixOptionTool(executor),
    createNixDoctorTool(executor),

    // Flake tools
    createFlakeInitTool(executor),
    createFlakeShowTool(executor),
    createFlakeCheckTool(executor),
    createFlakeUpdateTool(executor),
    createFlakeTemplateTool(),

    // Devenv tools
    createDevenvUpTool(executor),
    createDevenvShellTool(executor),
    createDevenvGenerateTool(),
    createDevenvValidateTool(executor),
    createDevenvExportTool(executor),

    // direnv tools
    createDirenvGenerateTool(),
    createDirenvStatusTool(),

    // NixOS and Home Manager tools (explicit inputs required for mutations)
    createNixosRebuildTool(),
    createNixosOptionTool(),
    createNixosModuleGenTool(),
    createNixosHardwareTool(),
    createNixosTestTool(),
    createHmSwitchTool(),
    createHmGenerateTool(),
    createHmNewsTool(),

    // Knowledge Graph tools
    createKnowledgeQueryTool(knowledgeGraph, knowledgeOptions),
    createKnowledgeGraphTool(knowledgeGraph),
    createKnowledgeExamplesTool(knowledgeGraph),

    // Pipeline tools
    createPipelineRunTool(pipelineEngine),
    createPipelineListTool(pipelineEngine),
  ];
}

// Hook for pre-tool execution
export async function preToolHook(toolName: string, _args: Record<string, unknown>): Promise<void> {
  // Log tool invocation
  console.debug(`[nix] Pre-tool: ${toolName}`);
}

// Hook for post-tool execution
export async function postToolHook(toolName: string, _args: Record<string, unknown>, result: any): Promise<void> {
  // Log tool completion
  console.debug(`[nix] Post-tool: ${toolName}`, { success: result?.success });
}