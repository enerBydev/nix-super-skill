// tools.nix.hm.generate implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { writeFile, mkdir } from "fs/promises";
import { join } from "path";

export function createHmGenerateTool(): Tool {
  return {
    name: "nix.hm.generate",
    description: "Generate home.nix configuration from dotfiles",
    parameters: {
      type: "object",
      properties: {
        outputDir: { type: "string", description: "Output directory" },
        username: { type: "string", description: "Username" },
        packages: { type: "array", items: { type: "string" }, description: "Packages to include" },
        dotfilesDir: { type: "string", description: "Directory with dotfiles to symlink" },
      },
      required: ["outputDir", "username"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.hm.generate", async (_span) => {
        const options = params as {
          outputDir: string;
          username: string;
          packages?: string[];
          dotfilesDir?: string;
        };

        const content = generateHomeConfig(options);

        try {
          await mkdir(options.outputDir, { recursive: true });
          const filePath = join(options.outputDir, "home.nix");
          await writeFile(filePath, content);

          return successResult({
            username: options.username,
            filePath,
            content,
            message: `Home config generated at ${filePath}`,
          });
        } catch (error) {
          return errorResult(
            error instanceof Error ? error.message : String(error),
            { username: options.username, outputDir: options.outputDir }
          );
        }
      });
    },
  };
}

function generateHomeConfig(options: {
  username: string;
  packages?: string[];
  dotfilesDir?: string;
}): string {
  const pkgs = options.packages?.map((p) => `      ${p}`).join("\n") || "";
  const dotfiles = options.dotfilesDir
    ? `
  home.fileMatches = [
    {
      pattern = "*";
      exclude = [ ".git" ];
      type = "symlink";
      source = "${options.dotfilesDir}";
    }
  ];`
    : "";

  return `{ config, lib, pkgs, ... }:

{
  home.username = "${options.username}";
  home.homeDirectory = "/home/${options.username}";

  home.stateVersion = "24.11";

  home.packages = with pkgs; [
${pkgs}
  ];

${dotfiles}

  # Example programs
  programs.bash.enable = true;
  programs.bash.shellAlias = {
    ll = "ls -l";
    la = "ls -la";
    ls = "ls --color=auto";
  };

  programs.git.enable = true;
  programs.git.userName = "${options.username}";
  programs.git.userEmail = "${options.username}@example.com";

  # XDG directories
  xdg.configFile."nvim/init.lua".text = ''
    vim.opt.number = true
    vim.opt.relativenumber = true
  '';

  # Home Manager options
  programs.home-manager.enable = true;
}
`;
}