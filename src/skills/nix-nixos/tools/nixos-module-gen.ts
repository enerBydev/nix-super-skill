// tools.nix.nixos.module.gen implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { nixStringLiteral } from "../../../core/nix-literal.js";
import { mkdir, writeFile } from "fs/promises";
import { isAbsolute, relative, resolve } from "path";

// A module name is an attribute path: dot-separated segments made of letters,
// digits, underscores, apostrophes and hyphens. This rejects path separators,
// `..`, quotes and every character that could escape the output directory or
// the generated attribute set. Segments that are not plain Nix identifiers are
// still quoted in the generated code.
const MODULE_NAME_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_'-]*$/;
const NIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_']*$/;

export function parseModuleName(moduleName: string): string[] | null {
  if (moduleName.length === 0 || isAbsolute(moduleName) || moduleName.includes("\\")) return null;
  const segments = moduleName.split(".");
  if (segments.some((segment) => segment === ".." || !MODULE_NAME_SEGMENT.test(segment))) return null;
  return segments;
}

function attrSegment(segment: string): string {
  return NIX_IDENTIFIER.test(segment) ? segment : nixStringLiteral(segment);
}

/** Resolve `name` under `baseDir`, returning null when it escapes the directory. */
function resolveWithin(baseDir: string, name: string): string | null {
  const base = resolve(baseDir);
  const full = resolve(base, name);
  const rel = relative(base, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return full;
}

export function createNixosModuleGenTool(): Tool {
  return {
    name: "nix.nixos.module.gen",
    description: "Generate a NixOS module skeleton",
    parameters: {
      type: "object",
      properties: {
        moduleName: { type: "string", description: "Name of the module (e.g., my-service)" },
        outputDir: { type: "string", description: "Output directory for the module file" },
        enableOption: { type: "boolean", default: true, description: "Generate enable option" },
      },
      required: ["moduleName", "outputDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.nixos.module.gen", async (_span) => {
        const options = params as {
          moduleName: string;
          outputDir: string;
          enableOption?: boolean;
        };

        const moduleName = options.moduleName;
        const segments = parseModuleName(moduleName);
        if (!segments) {
          return errorResult(
            "moduleName must be a dot-separated Nix identifier (letters, digits, _, ', -); " +
            "absolute paths, path separators and '..' are rejected",
            { moduleName, outputDir: options.outputDir }
          );
        }

        const filePath = resolveWithin(options.outputDir, `${moduleName}.nix`);
        if (!filePath) {
          return errorResult("moduleName resolves outside outputDir", {
            moduleName,
            outputDir: options.outputDir,
          });
        }

        const enableOption = options.enableOption ?? true;
        const content = generateModuleContent(segments, enableOption);

        try {
          await mkdir(options.outputDir, { recursive: true });
          await writeFile(filePath, content);

          return successResult({
            moduleName,
            filePath,
            content,
            message: `Module ${moduleName} generated at ${filePath}`,
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { moduleName, outputDir: options.outputDir }
          );
        }
      });
    },
  };
}

export function generateModuleContent(segments: string[], enableOption: boolean): string {
  const moduleName = segments.join(".");
  const attrPath = segments.map(attrSegment).join(".");
  const name = nixStringLiteral(moduleName);
  const optionsBlock = enableOption
    ? `  options.${attrPath} = {
    enable = lib.mkEnableOption ${name};

    package = lib.mkOption {
      type = lib.types.package;
      description = ${nixStringLiteral(`Package to use for ${moduleName}`)};
    };
  };`
    : `  options.${attrPath} = {};`;
  const configBlock = enableOption
    ? `  config = lib.mkIf config.${attrPath}.enable {
    # Add your system configuration here
    # Example:
    # environment.systemPackages = [ config.${attrPath}.package ];
  };`
    : `  config = {
    # Add your system configuration here
  };`;
  return `{ config, lib, pkgs, ... }:

{
${optionsBlock}

${configBlock}

}
`;
}
