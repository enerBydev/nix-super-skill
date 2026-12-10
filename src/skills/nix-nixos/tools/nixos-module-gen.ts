// tools.nix.nixos.module.gen implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";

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
        const enableOption = options.enableOption ?? true;

        const content = generateModuleContent(moduleName, enableOption);

        try {
          await mkdir(options.outputDir, { recursive: true });
          const filePath = join(options.outputDir, `${moduleName}.nix`);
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

const NIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function nixAttribute(name: string): string {
  return NIX_IDENTIFIER.test(name) ? name : JSON.stringify(name);
}

export function generateModuleContent(moduleName: string, enableOption: boolean): string {
  const attr = nixAttribute(moduleName);
  const optionPath = `config.${attr}`;
  const packageDefault = NIX_IDENTIFIER.test(moduleName)
    ? `      default = pkgs.${moduleName};\n`
    : "";
  const optionsBlock = enableOption
    ? `    enable = lib.mkEnableOption ${JSON.stringify(moduleName)};

    package = lib.mkOption {
      type = lib.types.package;
${packageDefault}      description = "Package to use for ${moduleName}";
    };`
    : `    # Options for ${moduleName}`;

  return `{ config, lib, pkgs, ... }:

{
  options.${attr} = {
${optionsBlock}
  };

${enableOption
    ? `  config = lib.mkIf ${optionPath}.enable {
    # Add your system configuration here
    # Example:
    # environment.systemPackages = [ ${optionPath}.package ];
  };`
    : `  config = {
    # Add your system configuration here
  };`}

  # Meta information for documentation
  # module: ${moduleName}
  # description: NixOS module for ${moduleName}
}
`;
}
