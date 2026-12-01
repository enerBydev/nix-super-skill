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

function generateModuleContent(moduleName: string, enableOption: boolean): string {
  return `{ config, lib, pkgs, ... }:

${enableOption ? `
  options.${moduleName} = {
    enable = lib.mkEnableOption "${moduleName}";

    package = lib.mkOption {
      type = lib.types.package;
      default = pkgs.${moduleName};
      description = "Package to use for ${moduleName}";
    };
  };` : `
  options.${moduleName} = lib.mkAttrs {};`}

  config = lib.mkIf config.${moduleName}.enable {
    # Add your system configuration here
    # Example:
    # environment.systemPackages = [ config.${moduleName}.package ];
  };

  # Meta information for documentation
  meta = {
    module = "${moduleName}";
    description = "NixOS module for ${moduleName}";
  };
`;
}