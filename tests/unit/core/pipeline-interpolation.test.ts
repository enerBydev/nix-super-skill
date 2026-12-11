import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PipelineEngine } from "../../../src/core/pipeline-engine.js";
import { nixStringLiteral } from "../../../src/core/nix-literal.js";
import { successResult, Tool } from "../../../src/core/types.js";

const echoTool: Tool = {
  name: "test.tool",
  description: "Echo params",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
  execute: async (params) => successResult(params),
};

const nixEvalTool: Tool = {
  name: "nix.eval",
  description: "Echo the expression it would evaluate",
  parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
  execute: async (params) => successResult(params.expression),
};

const INJECTION = '"; builtins.readFile /etc/hostname; #';
const DOLLAR = "${builtins.readFile /etc/hostname}";

describe("pipeline interpolation contract", () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = undefined;
  });

  async function engineFrom(yaml: string, tools: Tool[] = [echoTool, nixEvalTool]): Promise<PipelineEngine> {
    dir = await mkdtemp(join(tmpdir(), "pipeline-interpolation-"));
    await writeFile(join(dir, "pipeline.yaml"), yaml);
    const engine = new PipelineEngine(dir, tools);
    await engine.loadPipelines();
    return engine;
  }

  it("encodes {{#nix}} parameters as Nix string literals", async () => {
    const engine = await engineFrom(`
name: encode
description: Encode
version: "1.0.0"
params:
  - name: value
    type: string
    required: true
steps:
  - id: step
    tool: test.tool
    params:
      value: "prefix {{#nix value}} suffix"
`);
    const result = await engine.run({ pipeline: "encode", params: { value: INJECTION } });
    expect(result.success).toBe(true);
    if (result.success) {
      const rendered = (result.data.steps[0]!.output as { value: string }).value;
      expect(rendered).toBe(`prefix "\\"; builtins.readFile /etc/hostname; #" suffix`);
    }
  });

  it("encodes non-string {{#nix}} parameters structurally", async () => {
    const engine = await engineFrom(`
name: structured
description: Structured
version: "1.0.0"
params:
  - name: systems
    type: array
    items: { type: string }
    default: ["x86_64-linux", "aarch64-linux"]
  - name: flag
    type: boolean
    default: true
steps:
  - id: step
    tool: test.tool
    params:
      value: "systems = {{#nix systems}}; flag = {{#nix flag}};"
`);
    const result = await engine.run({ pipeline: "structured", params: {} });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data.steps[0]!.output as { value: string }).value)
        .toBe('systems = [ "x86_64-linux" "aarch64-linux" ]; flag = true;');
    }
  });

  it("rejects raw parameter interpolation into nix.eval expressions at load time", async () => {
    await expect(engineFrom(`
name: unsafe
description: Unsafe
version: "1.0.0"
params:
  - name: buildPath
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: "(import {{buildPath}}/flake.nix).inputs"
`)).rejects.toThrow(/interpolates \{\{buildPath\}\} directly into Nix source.*use \{\{#nix buildPath\}\}/);
  });

  it("rejects interpolation into nix.eval strict, which controls impure evaluation", async () => {
    await expect(engineFrom(`
name: unsafe-strict
description: Unsafe strict
version: "1.0.0"
params:
  - name: strict
    type: boolean
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: "1 + 1"
      strict: "{{strict}}"
`)).rejects.toThrow(/interpolates into strict.*literal boolean.*impure evaluation/);
  });

  it("rejects {{#json}} in nix.eval expressions", async () => {
    await expect(engineFrom(`
name: unsafe-json
description: Unsafe JSON
version: "1.0.0"
params:
  - name: projectName
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: 'builtins.toJSON { projectName = "{{projectName}}"; }'
`)).rejects.toThrow(/directly into Nix source/);
  });

  it("rejects {{#nix}} references to undeclared parameters", async () => {
    await expect(engineFrom(`
name: unknown
description: Unknown
version: "1.0.0"
params: []
steps:
  - id: step
    tool: nix.eval
    params:
      expression: "{{#nix missing}}"
`)).rejects.toThrow(/unknown parameter or step output/);
  });

  it("rejects raw step output interpolation into nix.eval expressions", async () => {
    await expect(engineFrom(`
name: unsafe-step
description: Unsafe step
version: "1.0.0"
params: []
steps:
  - id: first
    tool: test.tool
    params: {}
  - id: second
    tool: nix.eval
    params:
      expression: '{{first.value}} + "!"'
    dependsOn: [first]
`)).rejects.toThrow(/use \{\{#nix first\.value\}\}/);
  });

  it("allows {{#nix}}, {{#if}} and encoded step output references in nix.eval expressions", async () => {
    const engine = await engineFrom(`
name: allowed
description: Allowed
version: "1.0.0"
params:
  - name: value
    type: string
    required: true
steps:
  - id: first
    tool: test.tool
    params:
      value: "{{value}}"
  - id: second
    tool: nix.eval
    params:
      expression: '{{#if value}}{{#nix value}}{{else}}null{{/if}}'
  - id: third
    tool: nix.eval
    params:
      expression: '{{#nix first.value}}'
    dependsOn: [first]
`);
    const result = await engine.run({ pipeline: "allowed", params: { value: INJECTION } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      expect(result.data.steps[0]!.output).toEqual({ value: INJECTION });
      expect(result.data.steps[1]!.output).toBe(nixStringLiteral(INJECTION));
      expect(result.data.steps[2]!.output).toBe(nixStringLiteral(INJECTION));
    }
  });

  it("uses one grammar for validation and expansion (double spaces, dotted refs)", async () => {
    const engine = await engineFrom(`
name: grammar
description: Grammar
version: "1.0.0"
params:
  - name: value
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: '{{#nix  value}} + {{#nix value}}'
`);
    const result = await engine.run({ pipeline: "grammar", params: { value: "x" } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data.steps[0]!.output).toBe('"x" + "x"');
  });

  it("rejects tokens the expander cannot parse instead of leaving them raw", async () => {
    await expect(engineFrom(`
name: dotted
description: Dotted
version: "1.0.0"
params:
  - name: value
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: "{{a.b.c}}"
`)).rejects.toThrow(/invalid interpolation token \{\{a\.b\.c\}\}/);
  });

  it("allows raw interpolation into the argv path of nix.eval file", async () => {
    const engine = await engineFrom(`
name: file-path
description: File path
version: "1.0.0"
params:
  - name: path
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      file: "{{path}}"
`, [{
      name: "nix.eval",
      description: "Echo params",
      parameters: { type: "object", properties: {}, required: [], additionalProperties: true },
      execute: async (params) => successResult(params),
    }]);
    const result = await engine.run({ pipeline: "file-path", params: { path: "/tmp/demo.nix" } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) expect(result.data.steps[0]!.output).toEqual({ file: "/tmp/demo.nix" });
  });

  it("encodes path references as Nix path values", async () => {
    const engine = await engineFrom(`
name: path
description: Path
version: "1.0.0"
params:
  - name: absolute
    type: string
    required: true
  - name: relative
    type: string
    required: true
steps:
  - id: step
    tool: nix.eval
    params:
      expression: 'import ({{#nix-path absolute}} + "/flake.nix")'
  - id: relativeStep
    tool: nix.eval
    params:
      expression: 'import ({{#nix-path relative}} + "/flake.nix")'
`);
    const result = await engine.run({ pipeline: "path", params: { absolute: "/tmp/demo", relative: "demo" } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      expect(result.data.steps[0]!.output).toBe('import ((/. + "/tmp/demo") + "/flake.nix")');
      expect(result.data.steps[1]!.output).toBe('import ((./. + "/demo") + "/flake.nix")');
    }
  });

  it("does not re-expand inserted values", async () => {
    const engine = await engineFrom(`
name: reexpand
description: Re-expansion
version: "1.0.0"
params:
  - name: p
    type: string
    required: true
  - name: secret
    type: string
    required: true
steps:
  - id: step
    tool: test.tool
    params:
      value: "{{#nix p}}"
`);
    const secret = '"; evil = true; x = "';
    const result = await engine.run({ pipeline: "reexpand", params: { p: "{{json secret}}", secret } });
    expect(result.success, result.success ? undefined : result.error).toBe(true);
    if (result.success) {
      const rendered = (result.data.steps[0]!.output as { value: string }).value;
      // The inserted literal is the escaped payload, not the expanded secret.
      expect(rendered).toBe(nixStringLiteral("{{json secret}}"));
      expect(rendered).not.toContain("evil = true");
    }
  });

  it("does not let a parameter close the string it is embedded in", async () => {
    const engine = await engineFrom(`
name: dollar
description: Dollar
version: "1.0.0"
params:
  - name: value
    type: string
    required: true
steps:
  - id: step
    tool: test.tool
    params:
      value: '{{#nix value}}'
`);
    const result = await engine.run({ pipeline: "dollar", params: { value: DOLLAR } });
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data.steps[0]!.output as { value: string }).value)
        .toBe('"\\$' + '{builtins.readFile /etc/hostname}"');
    }
  });
});
