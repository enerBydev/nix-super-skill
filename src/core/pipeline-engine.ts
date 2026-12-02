// YAML Pipeline Engine

import { Tool, ToolResult, PipelineRunOptions, PipelineResult, PipelineStepResult, successResult, errorResult } from "./types.js";
import { withSpan } from "./tracing.js";

export interface PipelineStep {
  id: string;
  tool: string;
  params: Record<string, unknown>;
  dependsOn?: string[];
}

export interface Pipeline {
  name: string;
  description: string;
  version: string;
  params: Record<string, { type: string; required?: boolean; default?: unknown }>;
  steps: PipelineStep[];
  outputs: Record<string, string>; // outputName -> stepId.outputField
}

export class PipelineEngine {
  private pipelines: Map<string, Pipeline> = new Map();
  private tools: Map<string, Tool> = new Map();

  constructor(_pipelinesDir: string, tools: Tool[]) {
    for (const tool of tools) {
      this.registerTool(tool);
    }
    // Load pipelines will be called separately
  }

  registerTool(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  async loadPipelines(_pipelinesDir: string): Promise<void> {
    // In a real implementation, this would read YAML files from the directory
    // For now, we'll register built-in pipelines programmatically
    this.registerBuiltinPipelines();
  }

  private registerBuiltinPipelines(): void {
    // new-project pipeline
    this.pipelines.set("new-project", {
      name: "new-project",
      description: "Create new project with flake + devenv from scratch",
      version: "1.0.0",
      params: {
        language: { type: "string", required: true },
        framework: { type: "string", required: false },
        projectName: { type: "string", required: true },
        useNixosModule: { type: "boolean", default: false },
      },
      steps: [
        {
          id: "init_flake",
          tool: "nix.flake.init",
          params: {
            template: "github:nix-super-skill/templates#{{language}}-app",
            targetDir: "./{{projectName}}",
          },
        },
        {
          id: "generate_devenv",
          tool: "nix.devenv.generate",
          params: {
            projectDir: "./{{projectName}}",
            language: "{{language}}",
            framework: "{{framework}}",
            services: "{{#if useNixosModule}}[\"postgresql\", \"redis\"]{{else}}[]{{/if}}",
          },
        },
        {
          id: "validate",
          tool: "nix.devenv.validate",
          params: {
            projectDir: "./{{projectName}}",
          },
        },
        {
          id: "first_build",
          tool: "nix.build",
          params: {
            path: "./{{projectName}}",
          },
        },
      ],
      outputs: {
        projectDir: "init_flake.targetDir",
        flakePath: "init_flake.targetDir/flake.nix",
        devenvPath: "generate_devenv.projectDir/devenv.yaml",
      },
    });

    // migrate-shell pipeline
    this.pipelines.set("migrate-shell", {
      name: "migrate-shell",
      description: "Migrate shell.nix to flake + devenv",
      version: "1.0.0",
      params: {
        shellPath: { type: "string", required: true },
        targetDir: { type: "string", required: true },
      },
      steps: [
        {
          id: "analyze_shell",
          tool: "nix.eval",
          params: {
            expression: "builtins.fromJSON (builtins.toJSON (import {{shellPath}}))",
            strict: false,
          },
        },
        {
          id: "init_flake",
          tool: "nix.flake.init",
          params: {
            template: "github:nix-super-skill/templates#migrated-project",
            targetDir: "{{targetDir}}",
          },
        },
        {
          id: "generate_devenv",
          tool: "nix.devenv.generate",
          params: {
            projectDir: "{{targetDir}}",
            language: "generic",
          },
        },
      ],
      outputs: {},
    });

    // debug-build pipeline
    this.pipelines.set("debug-build", {
      name: "debug-build",
      description: "Analyze failed build and provide diagnostic report",
      version: "1.0.0",
      params: {
        buildPath: { type: "string", required: true },
        errorLog: { type: "string", required: true },
      },
      steps: [
        {
          id: "parse_error",
          tool: "nix.eval",
          params: {
            expression: "''{{errorLog}}''",
          },
        },
        {
          id: "check_deps",
          tool: "nix.eval",
          params: {
            expression: "(import {{buildPath}}/flake.nix).inputs",
            strict: false,
          },
        },
      ],
      outputs: {},
    });
  }

  async run(options: PipelineRunOptions): Promise<ToolResult<PipelineResult>> {
    return withSpan("pipeline.run", async (_span) => {
      const pipeline = this.pipelines.get(options.pipeline);
      if (!pipeline) {
        return errorResult(`Pipeline not found: ${options.pipeline}`);
      }

      const startTime = Date.now();
      const stepResults: Map<string, PipelineStepResult> = new Map();
      const outputs: Record<string, unknown> = {};

      const resolved = this.resolveParams(pipeline, options.params);
      if ("error" in resolved) return errorResult(resolved.error);
      const pipelineParams = resolved.params;

      // Execute steps in dependency order
      const executed = new Set<string>();
      const remaining = [...pipeline.steps];

      while (remaining.length > 0) {
        let progress = false;

        for (let i = 0; i < remaining.length; i++) {
          const step = remaining[i];
          if (!step) continue;
          const depsMet = (step.dependsOn ?? []).every((d) => executed.has(d));

          if (depsMet) {
            const result = await this.executeStep(step, pipelineParams, stepResults);
            stepResults.set(step.id, result);

            if (!result.success) {
              return errorResult(`Step ${step.id} failed: ${result.error}`, {
                steps: Array.from(stepResults.values()),
                tookMs: Date.now() - startTime,
              });
            }

            executed.add(step.id);
            remaining.splice(i, 1);
            progress = true;
            break;
          }
        }

        if (!progress) {
          return errorResult("Circular dependency or missing dependency in pipeline");
        }
      }

      // Extract outputs
      for (const [outputName, outputRef] of Object.entries(pipeline.outputs)) {
        const parts = outputRef.split(".");
        const stepId = parts[0];
        const field = parts[1];
        if (!stepId || !field) continue;
        const stepResult = stepResults.get(stepId);
        if (stepResult && stepResult.output) {
          outputs[outputName] = (stepResult.output as Record<string, unknown>)[field];
        }
      }

      return successResult({
        success: true,
        outputs,
        steps: Array.from(stepResults.values()),
        tookMs: Date.now() - startTime,
      });
    });
  }

  private resolveParams(
    pipeline: Pipeline,
    provided: Record<string, unknown>
  ): { params: Record<string, unknown> } | { error: string } {
    const params = { ...provided };
    for (const name of Object.keys(provided)) {
      if (!Object.hasOwn(pipeline.params, name)) return { error: `Unknown parameter: ${name}` };
    }

    for (const [name, spec] of Object.entries(pipeline.params)) {
      if (params[name] === undefined && Object.hasOwn(spec, "default")) {
        params[name] = spec.default;
      }
      if (spec.required && params[name] === undefined) {
        return { error: `Missing required parameter: ${name}` };
      }
      if (params[name] === undefined) continue;

      const value = params[name];
      const valid = spec.type === "string" ? typeof value === "string"
        : spec.type === "boolean" ? typeof value === "boolean"
        : spec.type === "number" ? typeof value === "number" && Number.isFinite(value)
        : spec.type === "integer" ? typeof value === "number" && Number.isInteger(value)
        : spec.type === "array" ? Array.isArray(value)
        : spec.type === "object" ? typeof value === "object" && value !== null && !Array.isArray(value)
        : false;
      if (!valid) return { error: `Parameter ${name} must be ${spec.type}` };
    }
    return { params };
  }

  private interpolateParams(
    params: Record<string, unknown>,
    pipelineParams: Record<string, unknown>,
    stepResults: Map<string, PipelineStepResult>
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(params)) {
      const interpolated = this.interpolateValue(value, pipelineParams, stepResults);
      if (interpolated !== undefined) result[key] = interpolated;
    }
    return result;
  }

  private interpolateValue(
    value: unknown,
    pipelineParams: Record<string, unknown>,
    stepResults: Map<string, PipelineStepResult>
  ): unknown {
    if (Array.isArray(value)) {
      return value.map((item) => this.interpolateValue(item, pipelineParams, stepResults));
    }
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [
        key,
        this.interpolateValue(item, pipelineParams, stepResults),
      ]));
    }
    if (typeof value !== "string") return value;

    const conditional = value.match(/^\{\{#if (\w+)\}\}([\s\S]*)\{\{else\}\}([\s\S]*)\{\{\/if\}\}$/);
    if (conditional) {
      const [, name, whenTrue, whenFalse] = conditional;
      if (!Object.hasOwn(pipelineParams, name!)) throw new Error(`Unknown pipeline parameter: ${name}`);
      const selected = pipelineParams[name!] ? whenTrue! : whenFalse!;
      const interpolated = this.interpolateValue(selected, pipelineParams, stepResults);
      if (typeof interpolated === "string") {
        try {
          return JSON.parse(interpolated);
        } catch {
          return interpolated;
        }
      }
      return interpolated;
    }

    const exactParam = value.match(/^\{\{(\w+)\}\}$/);
    if (exactParam) return pipelineParams[exactParam[1]!];

    const exactStep = value.match(/^\{\{(\w+)\.(\w+)\}\}$/);
    if (exactStep) {
      const result = stepResults.get(exactStep[1]!);
      if (!result?.output || typeof result.output !== "object") {
        throw new Error(`Step output not available: ${exactStep[1]}.${exactStep[2]}`);
      }
      return (result.output as Record<string, unknown>)[exactStep[2]!];
    }

    let interpolated = value.replace(/\{\{(?:#)?json (\w+)\}\}/g, (_match, name: string) => {
      if (!Object.hasOwn(pipelineParams, name)) throw new Error(`Unknown pipeline parameter: ${name}`);
      return JSON.stringify(pipelineParams[name]);
    });
    interpolated = interpolated.replace(/\{\{(\w+)\.(\w+)\}\}/g, (_match, stepId: string, field: string) => {
      const result = stepResults.get(stepId);
      if (!result?.output || typeof result.output !== "object") {
        throw new Error(`Step output not available: ${stepId}.${field}`);
      }
      return String((result.output as Record<string, unknown>)[field] ?? "");
    });
    return interpolated.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
      return String(pipelineParams[name] ?? "");
    });
  }

  private async executeStep(
    step: PipelineStep,
    pipelineParams: Record<string, unknown>,
    stepResults: Map<string, PipelineStepResult>
  ): Promise<PipelineStepResult> {
    const tool = this.tools.get(step.tool);
    if (!tool) {
      return {
        id: step.id,
        tool: step.tool,
        success: false,
        output: undefined,
        error: `Tool not found: ${step.tool}`,
        tookMs: 0,
      };
    }

    const startTime = Date.now();
    try {
      const interpolatedParams = this.interpolateParams(step.params, pipelineParams, stepResults);
      const result = await tool.execute(interpolatedParams);

      return {
        id: step.id,
        tool: step.tool,
        success: result.success,
        output: result.data,
        error: result.error,
        tookMs: Date.now() - startTime,
      };
    } catch (error) {
      return {
        id: step.id,
        tool: step.tool,
        success: false,
        output: undefined,
        error: String(error),
        tookMs: Date.now() - startTime,
      };
    }
  }

  listPipelines(): string[] {
    return Array.from(this.pipelines.keys());
  }

  getPipeline(name: string): Pipeline | undefined {
    return this.pipelines.get(name);
  }
}