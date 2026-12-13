// YAML Pipeline Engine

import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { Tool, ToolResult, PipelineRunOptions, PipelineResult, PipelineStepResult, successResult, errorResult } from "./types.js";
import { AgentProtocol } from "./agent-protocol.js";
import { nixStringLiteral, nixValue } from "./nix-literal.js";
import { withSpan } from "./tracing.js";

const DEFAULT_PIPELINES_DIR = fileURLToPath(new URL("../pipelines/", import.meta.url));

// Resolves the target directory of a generated project exactly once, so every
// step of a pipeline writes to the same place.
//
// projectName used to be passed to the steps verbatim: a bare name became a
// relative path under the process working directory (often $HOME), and an
// absolute path silently escaped whatever root the caller intended. The rules
// now are:
// - projectDir (absolute path) is the explicit target and always wins.
// - projectName as an absolute path is the target only when allowAbsoluteName
//   is set; otherwise it is rejected instead of being used as a directory.
// - a bare projectName is a name, never a path: it is created under a fresh
//   directory in the OS temp directory, and the caller gets that directory back.
// - relative paths containing ".." are rejected.
// A bare projectName always lands in a fresh temp directory instead of $HOME,
// so a pipeline can never write into the home directory by default.
export interface ProjectTargetResult {
  projectDir: string;
  /** True when a temp directory was created because only a bare name was given. */
  temporary: boolean;
}

export type ProjectTarget = ProjectTargetResult | { error: string };

const BARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isBareProjectName(name: string): boolean {
  return BARE_NAME.test(name) && name !== "." && name !== "..";
}

function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]/).includes("..");
}

export function resolveProjectTarget(
  name: string,
  projectDir?: string,
  options: { allowAbsoluteName?: boolean } = {}
): ProjectTarget {
  if (projectDir !== undefined && projectDir !== "") {
    if (hasParentSegment(projectDir)) {
      return { error: `projectDir must not contain "..": ${projectDir}` };
    }
    if (!isAbsolute(projectDir)) {
      return { error: `projectDir must be an absolute path: ${projectDir}` };
    }
    return { projectDir: resolve(projectDir), temporary: false };
  }

  if (isAbsolute(name)) {
    if (hasParentSegment(name)) {
      return { error: `projectName must not contain "..": ${name}` };
    }
    if (!options.allowAbsoluteName) {
      return {
        error: `projectName must be a bare name, not an absolute path: ${name}; pass projectDir for an explicit target`,
      };
    }
    return { projectDir: resolve(name), temporary: false };
  }

  if (hasParentSegment(name)) {
    return { error: `projectName must not contain "..": ${name}` };
  }
  if (!isBareProjectName(name)) {
    return {
      error: `projectName must be a bare name (letters, digits, ".", "_", "-") without a path separator: ${name}; pass projectDir for an explicit target`,
    };
  }

  // The parent stays short: a valid project name can be ~200 characters, and
  // repeating it in the parent component would exceed the 255-byte filename
  // limit. The final component is still the project name.
  return { projectDir: join(tmpdir(), `nix-project-${randomUUID()}`, name), temporary: true };
}

const PROJECT_TEMPLATES: Record<string, string> = {
  rust: "rust-app",
  python: "python-pkg",
  nodejs: "nodejs-app",
  go: "go-service",
  haskell: "haskell-lib",
};

function matchesPipelineType(value: unknown, type: string): boolean {
  return type === "string" ? typeof value === "string"
    : type === "boolean" ? typeof value === "boolean"
    : type === "number" ? typeof value === "number" && Number.isFinite(value)
    : type === "integer" ? typeof value === "number" && Number.isInteger(value)
    : type === "array" ? Array.isArray(value)
    : type === "object" ? typeof value === "object" && value !== null && !Array.isArray(value)
    : false;
}

// One token grammar shared by load-time validation and runtime expansion, so
// a token the validator accepts can never be silently left unexpanded (or the
// other way around).
type InterpolationToken =
  | { kind: "param"; name: string }
  | { kind: "step"; name: string; field: string }
  | { kind: "nix"; name: string; field?: string }
  | { kind: "nix-path"; name: string; field?: string }
  | { kind: "nixList"; name: string }
  | { kind: "json"; name: string }
  | { kind: "template"; name: string }
  | { kind: "if"; name: string }
  | { kind: "else" }
  | { kind: "endif" };

const TOKEN_PATTERN = /\{\{([^{}]*)\}\}/g;
const CONDITIONAL_PATTERN = /^\{\{#if\s+([A-Za-z_][\w-]*)\}\}([\s\S]*)\{\{else\}\}([\s\S]*)\{\{\/if\}\}$/;
const NAME = "[A-Za-z_][\\w-]*";

function parseInterpolationToken(inner: string): InterpolationToken | null {
  if (inner === "else") return { kind: "else" };
  if (inner === "/if") return { kind: "endif" };
  const match = inner.match(new RegExp(`^(#?)(${NAME})(?:\\.(${NAME}))?(?:\\s+(${NAME})(?:\\.(${NAME}))?)?$`));
  if (!match) return null;
  const [, hash, name, field, rest, restField] = match;
  if (rest !== undefined) {
    if (name === "json") return { kind: "json", name: rest };
    if (!hash) return null;
    if (name === "nix") return { kind: "nix", name: rest, field: restField };
    if (name === "nix-path") return { kind: "nix-path", name: rest, field: restField };
    if (name === "nixList") return { kind: "nixList", name: rest };
    if (name === "template") return { kind: "template", name: rest };
    if (name === "if") return { kind: "if", name: rest };
    return null;
  }
  if (hash) return null;
  if (field) return { kind: "step", name: name!, field };
  return { kind: "param", name: name! };
}

// Encode a path parameter as a Nix *path* value instead of a string:
// absolute paths use `/. + "..."`, relative paths stay relative to the
// current working directory through `./. + "/..."`. A plain Nix string cannot
// be imported ("doesn't represent an absolute path") and relative path
// literals resolve against the expression's directory.
function nixPathValue(value: string): string {
  return isAbsolute(value)
    ? `(/. + ${nixStringLiteral(value)})`
    : `(./. + ${nixStringLiteral(`/${value}`)})`;
}

// Tools whose parameters are Nix source. `expression` is code and may only
// receive {{#nix ...}} values; `file` is passed as an argv path to --file and
// is therefore not interpolated into source (paths are validated by Nix).
const NIX_SOURCE_TOOLS = new Set(["nix.eval"]);
const NIX_SOURCE_FIELDS = ["expression"];
// `strict: false` enables impure evaluation (--impure), so it must never be
// controlled by interpolation; only a literal boolean is accepted.
const NIX_EVAL_BOOLEAN_FIELDS = ["strict"];

const PipelineFileSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  version: z.string().min(1),
  params: z.array(z.object({
    name: z.string().min(1),
    type: z.enum(["string", "boolean", "number", "integer", "array", "object"]),
    required: z.boolean().optional(),
    default: z.unknown().optional(),
    description: z.string().optional(),
    enum: z.array(z.unknown()).optional(),
    items: z.object({ type: z.string() }).passthrough().optional(),
  })).default([]),
  steps: z.array(z.object({
    id: z.string().min(1),
    tool: z.string().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
    dependsOn: z.array(z.string()).optional(),
    description: z.string().optional(),
  })).min(1),
  outputs: z.record(z.string(), z.string()).default({}),
});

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
  params: Record<string, {
    type: string;
    required?: boolean;
    default?: unknown;
    description?: string;
    enum?: unknown[];
    items?: { type: string };
  }>;
  steps: PipelineStep[];
  outputs: Record<string, string>; // outputName -> stepId.outputField
}

export class PipelineEngine {
  private pipelines: Map<string, Pipeline> = new Map();
  private tools: Map<string, Tool> = new Map();
  private agentProtocol = new AgentProtocol();
  private pipelinesDir: string;

  constructor(pipelinesDir: string = DEFAULT_PIPELINES_DIR, tools: Tool[]) {
    this.pipelinesDir = pipelinesDir;
    for (const tool of tools) {
      this.registerTool(tool);
    }
  }

  registerTool(tool: Tool): void {
    this.tools.set(tool.name, tool);
    this.agentProtocol.registerTool(tool);
  }

  async loadPipelines(pipelinesDir: string = this.pipelinesDir): Promise<void> {
    this.pipelines.clear();
    if (!pipelinesDir) {
      this.registerBuiltinPipelines();
      return;
    }

    let files: string[];
    try {
      files = (await readdir(pipelinesDir)).filter((file) => file.endsWith(".yaml")).sort();
    } catch (error) {
      throw new Error(`Unable to read pipelines directory ${pipelinesDir}: ${(error as Error).message}`);
    }
    if (files.length === 0) {
      this.registerBuiltinPipelines();
      return;
    }

    for (const file of files) {
      const path = join(pipelinesDir, file);
      let document: unknown;
      try {
        document = parseYaml(await readFile(path, "utf8"));
      } catch (error) {
        throw new Error(`Invalid pipeline YAML ${path}: ${(error as Error).message}`);
      }
      const parsed = PipelineFileSchema.safeParse(document);
      if (!parsed.success) {
        throw new Error(`Invalid pipeline ${path}: ${parsed.error.message}`);
      }
      const definition = parsed.data;
      const pipeline: Pipeline = {
        name: definition.name,
        description: definition.description,
        version: definition.version,
        params: Object.fromEntries(definition.params.map((param) => {
          const { name, ...spec } = param;
          return [name, spec];
        })),
        steps: definition.steps,
        outputs: definition.outputs,
      };
      this.validatePipeline(pipeline, path);
      if (this.pipelines.has(pipeline.name)) {
        throw new Error(`Duplicate pipeline name: ${pipeline.name}`);
      }
      this.pipelines.set(pipeline.name, pipeline);
    }
  }

  private validatePipeline(pipeline: Pipeline, source: string): void {
    const steps = new Map<string, PipelineStep>();
    for (const step of pipeline.steps) {
      if (steps.has(step.id)) throw new Error(`${source}: duplicate step id ${step.id}`);
      steps.set(step.id, step);
    }
    for (const step of pipeline.steps) {
      for (const dependency of step.dependsOn ?? []) {
        if (!steps.has(dependency)) {
          throw new Error(`${source}: step ${step.id} depends on missing step ${dependency}`);
        }
      }
      this.validateNixSourceInterpolation(pipeline, steps, step, source);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) throw new Error(`${source}: circular dependency involving ${id}`);
      if (visited.has(id)) return;
      visiting.add(id);
      for (const dependency of steps.get(id)?.dependsOn ?? []) visit(dependency);
      visiting.delete(id);
      visited.add(id);
    };
    for (const id of steps.keys()) visit(id);

    for (const [name, reference] of Object.entries(pipeline.outputs)) {
      const stepId = reference.split(".")[0];
      if (!stepId || !steps.has(stepId)) {
        throw new Error(`${source}: output ${name} references missing step ${stepId ?? "unknown"}`);
      }
    }
  }

  /**
   * Nix-source parameters must not receive raw text. Allowed tokens are
   * {{#nix ref}} / {{#nix-path ref}} / {{#nixList name}} (rendered as Nix
   * values, where ref is a pipeline parameter or a step output) and
   * {{#if}}/{{else}}/{{/if}}.
   */
  private validateNixSourceInterpolation(
    pipeline: Pipeline,
    steps: Map<string, PipelineStep>,
    step: PipelineStep,
    source: string
  ): void {
    if (!NIX_SOURCE_TOOLS.has(step.tool)) return;
    for (const field of NIX_EVAL_BOOLEAN_FIELDS) {
      const value = step.params[field];
      if (typeof value === "string" && /\{\{[^}]+\}\}/.test(value)) {
        throw new Error(
          `${source}: step ${step.id} interpolates into ${field}; use a literal boolean because it controls impure evaluation`
        );
      }
    }
    for (const field of NIX_SOURCE_FIELDS) {
      const value = step.params[field];
      if (typeof value !== "string") continue;
      for (const match of value.matchAll(TOKEN_PATTERN)) {
        const [token, inner] = match;
        const parsed = parseInterpolationToken(inner!);
        if (!parsed) {
          throw new Error(
            `${source}: step ${step.id} has an invalid interpolation token ${token} in Nix source (${field})`
          );
        }
        if (parsed.kind === "if" || parsed.kind === "else" || parsed.kind === "endif") continue;
        if (parsed.kind === "nix" || parsed.kind === "nix-path") {
          const known = parsed.field === undefined
            ? Object.hasOwn(pipeline.params, parsed.name)
            : steps.has(parsed.name);
          if (!known) {
            throw new Error(`${source}: step ${step.id} references unknown parameter or step output in ${token}`);
          }
          continue;
        }
        if (parsed.kind === "nixList") {
          if (!Object.hasOwn(pipeline.params, parsed.name)) {
            throw new Error(`${source}: step ${step.id} references unknown parameter in ${token}`);
          }
          continue;
        }
        const suggestion = parsed.kind === "step"
          ? `{{#nix ${parsed.name}.${parsed.field}}}`
          : `{{#nix ${parsed.name}}}`;
        throw new Error(
          `${source}: step ${step.id} interpolates ${token} directly into Nix source (${field}); ` +
          `use ${suggestion} so the value is encoded as a Nix value`
        );
      }
    }
  }

  private registerBuiltinPipelines(): void {
    // new-project pipeline
    this.pipelines.set("new-project", {
      name: "new-project",
      description: "Create new project with flake + devenv from scratch",
      version: "1.1.0",
      params: {
        language: { type: "string", required: true, enum: Object.keys(PROJECT_TEMPLATES) },
        framework: { type: "string", required: false },
        projectName: { type: "string", required: true },
        projectDir: { type: "string", required: false },
        allowAbsoluteProjectName: { type: "boolean", default: false },
        template: { type: "string", required: false },
        useNixosModule: { type: "boolean", default: false },
      },
      steps: [
        {
          id: "init_flake",
          tool: "nix.flake.init",
          params: {
            template: "{{#if template}}{{template}}{{else}}{{#template language}}{{/if}}",
            targetDir: "{{projectDir}}",
          },
        },
        {
          id: "generate_devenv",
          tool: "nix.devenv.generate",
          params: {
            projectDir: "{{projectDir}}",
            language: "{{language}}",
            framework: "{{framework}}",
            services: "{{#if useNixosModule}}[\"postgresql\", \"redis\"]{{else}}[]{{/if}}",
          },
        },
        {
          id: "validate",
          tool: "nix.devenv.validate",
          params: {
            projectDir: "{{projectDir}}",
          },
        },
        {
          id: "first_build",
          tool: "nix.build",
          params: {
            path: "{{projectDir}}",
          },
        },
      ],
      outputs: {
        projectDir: "init_flake.targetDir",
        flakePath: "init_flake.flakePath",
        devenvPath: "generate_devenv.path",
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
        template: { type: "string", required: false },
      },
      steps: [
        {
          id: "analyze_shell",
          tool: "nix.eval",
          params: {
            expression: "builtins.fromJSON (builtins.toJSON (import {{#nix-path shellPath}}))",
            strict: false,
          },
        },
        {
          id: "init_flake",
          tool: "nix.flake.init",
          params: {
            template: "{{#if template}}{{template}}{{else}}migrated-project{{/if}}",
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
            expression: "{{#nix errorLog}}",
          },
        },
        {
          id: "check_deps",
          tool: "nix.eval",
          params: {
            expression: "(import ({{#nix-path buildPath}} + \"/flake.nix\")).inputs",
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

      // Resolve the project target once (see resolveProjectTarget) and expose
      // it to steps as {{projectDir}}. Every step writes below this directory.
      // Scoped to new-project: a custom pipeline that merely declares a
      // projectDir param (for example to validate an existing directory) keeps
      // receiving the caller's value unchanged. Pipelines that use projectName
      // as a plain label (ci-pipeline) are untouched too.
      if (pipeline.name === "new-project" && Object.hasOwn(pipeline.params, "projectDir")) {
        const target = resolveProjectTarget(
          String(pipelineParams["projectName"] ?? ""),
          pipelineParams["projectDir"] === undefined ? undefined : String(pipelineParams["projectDir"]),
          { allowAbsoluteName: pipelineParams["allowAbsoluteProjectName"] === true }
        );
        if ("error" in target) return errorResult(target.error);
        pipelineParams["projectDir"] = target.projectDir;
      }

      if (options.dryRun) {
        const plannedSteps = pipeline.steps.map((step) => {
          const planned: PipelineStepResult = {
            id: step.id,
            tool: step.tool,
            success: true,
            dryRun: true,
            tookMs: 0,
          };
          try {
            planned.output = { params: this.interpolateParams(step.params, pipelineParams, new Map()) };
          } catch (error) {
            planned.success = false;
            planned.error = String(error);
          }
          return planned;
        });
        return successResult({
          success: true,
          dryRun: true,
          outputs: {},
          steps: plannedSteps,
          tookMs: Date.now() - startTime,
        }, { dryRun: true });
      }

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
    const errors: string[] = [];
    const unknown = Object.keys(provided).filter((name) => !Object.hasOwn(pipeline.params, name));
    if (unknown.length > 0) {
      errors.push(`Unknown parameter${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`);
    }

    const missing: string[] = [];
    for (const [name, spec] of Object.entries(pipeline.params)) {
      if (params[name] === undefined && Object.hasOwn(spec, "default")) {
        params[name] = spec.default;
      }
      if (spec.required && params[name] === undefined) {
        missing.push(name);
        continue;
      }
      if (params[name] === undefined) continue;

      const value = params[name];
      if (!matchesPipelineType(value, spec.type)) {
        errors.push(`Parameter ${name} must be ${spec.type}`);
        continue;
      }
      if (spec.enum && !spec.enum.some((allowed) => Object.is(allowed, value))) {
        errors.push(`Parameter ${name} must be one of: ${spec.enum.join(", ")}`);
        continue;
      }
      if (spec.type === "array" && Array.isArray(value) && spec.items && !value.every((item) => matchesPipelineType(item, spec.items!.type))) {
        errors.push(`Every item in ${name} must be ${spec.items.type}`);
      }
    }
    if (missing.length > 0) {
      errors.unshift(`Missing required parameter${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`);
    }

    return errors.length > 0 ? { error: errors.join("; ") } : { params };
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

    const conditional = value.match(CONDITIONAL_PATTERN);
    if (conditional) {
      const [, name, whenTrue, whenFalse] = conditional;
      const selected = pipelineParams[name!] ? whenTrue! : whenFalse!;
      const interpolated = this.interpolateValue(selected, pipelineParams, stepResults);
      // A Nix-encoded value is already a valid literal; re-parsing it as JSON
      // would strip the escaping and reintroduce injection.
      if (typeof interpolated === "string" && !/\{\{(?:#nix|#nix-path|#nixList) /.test(selected)) {
        try {
          return JSON.parse(interpolated);
        } catch {
          return interpolated;
        }
      }
      return interpolated;
    }

    // Keep whole-value references typed: {{param}} and {{step.field}} may
    // return arrays/objects unchanged instead of being stringified.
    const exact = value.match(/^\{\{([^{}]*)\}\}$/);
    if (exact) {
      const token = parseInterpolationToken(exact[1]!);
      if (token?.kind === "param") return pipelineParams[token.name];
      if (token?.kind === "step") {
        return this.resolveReference(token.name, token.field, pipelineParams, stepResults);
      }
    }

    // Single pass: text inserted by one token is never re-scanned as a token,
    // so an encoded value cannot be expanded a second time.
    return value.replace(TOKEN_PATTERN, (_match, inner: string) =>
      this.expandToken(inner, pipelineParams, stepResults));
  }

  private resolveReference(
    name: string,
    field: string | undefined,
    pipelineParams: Record<string, unknown>,
    stepResults: Map<string, PipelineStepResult>
  ): unknown {
    if (field === undefined) {
      if (!Object.hasOwn(pipelineParams, name)) throw new Error(`Unknown pipeline parameter: ${name}`);
      return pipelineParams[name];
    }
    const result = stepResults.get(name);
    if (!result?.output || typeof result.output !== "object") {
      throw new Error(`Step output not available: ${name}.${field}`);
    }
    return (result.output as Record<string, unknown>)[field];
  }

  private expandToken(
    inner: string,
    pipelineParams: Record<string, unknown>,
    stepResults: Map<string, PipelineStepResult>
  ): string {
    const token = parseInterpolationToken(inner);
    if (!token) throw new Error(`Invalid interpolation token: {{${inner}}}`);
    switch (token.kind) {
      case "param":
        return String(pipelineParams[token.name] ?? "");
      case "step":
        return String(this.resolveReference(token.name, token.field, pipelineParams, stepResults) ?? "");
      case "nix":
        return nixValue(this.resolveReference(token.name, token.field, pipelineParams, stepResults));
      case "nix-path": {
        const value = this.resolveReference(token.name, token.field, pipelineParams, stepResults);
        if (typeof value !== "string") {
          throw new Error(`Path reference ${token.name}${token.field ? `.${token.field}` : ""} must be a string`);
        }
        return nixPathValue(value);
      }
      case "nixList": {
        const items = pipelineParams[token.name];
        if (!Array.isArray(items)) throw new Error(`Pipeline parameter ${token.name} must be an array for #nixList`);
        return nixValue(items);
      }
      case "json":
        if (!Object.hasOwn(pipelineParams, token.name)) throw new Error(`Unknown pipeline parameter: ${token.name}`);
        return JSON.stringify(pipelineParams[token.name]);
      case "template": {
        const template = PROJECT_TEMPLATES[String(pipelineParams[token.name])];
        if (!template) throw new Error(`Unsupported project language: ${token.name}`);
        return template;
      }
      case "if":
      case "else":
      case "endif":
        throw new Error(`Conditional {{${inner}}} must span the whole value`);
    }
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
      const result = await this.agentProtocol.callTool(step.tool, interpolatedParams);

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