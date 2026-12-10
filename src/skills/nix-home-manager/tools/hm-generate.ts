// tools.nix.hm.generate implementation

import { Tool } from "../../../core/types.js";
import { ToolResult, successResult, errorResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { nixStringLiteral } from "../../../core/nix-literal.js";
import { mkdir, writeFile } from "fs/promises";
import { isAbsolute, relative, resolve } from "path";

const PACKAGE_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_'-]*$/;
const NIX_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_']*$/;

function isValidPackagePath(name: string): boolean {
  return name.length > 0 && name.split(".").every((segment) => PACKAGE_SEGMENT.test(segment));
}

function packageExpression(name: string): string {
  const path = name.split(".").map((segment) => (NIX_IDENTIFIER.test(segment) ? segment : nixStringLiteral(segment)));
  return `pkgs.${path.join(".")}`;
}

/** Resolve `name` under `baseDir`, returning null when it escapes the directory. */
function resolveWithin(baseDir: string, name: string): string | null {
  const base = resolve(baseDir);
  const full = resolve(base, name);
  const rel = relative(base, full);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return full;
}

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

        const invalidPackages = (options.packages ?? []).filter((name) => !isValidPackagePath(name));
        if (invalidPackages.length > 0) {
          return errorResult(
            `packages must be Nix attribute paths: ${invalidPackages.join(", ")}`,
            { username: options.username, outputDir: options.outputDir }
          );
        }

        const filePath = resolveWithin(options.outputDir, "home.nix");
        if (!filePath) {
          return errorResult("home.nix resolves outside outputDir", {
            username: options.username,
            outputDir: options.outputDir,
          });
        }

        const content = generateHomeConfig(options);

        try {
          await mkdir(options.outputDir, { recursive: true });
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
  const username = nixStringLiteral(options.username);
  const pkgs = options.packages?.map((p) => `      ${packageExpression(p)}`).join("\n") || "";
  const dotfiles = options.dotfilesDir
    ? `
  home.fileMatches = [
    {
      pattern = "*";
      exclude = [ ".git" ];
      type = "symlink";
      source = ${nixStringLiteral(options.dotfilesDir)};
    }
  ];`
    : "";

  return `{ config, lib, pkgs, ... }:

{
  home.username = ${username};
  home.homeDirectory = ${nixStringLiteral(`/home/${options.username}`)};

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
  programs.git.userName = ${username};
  programs.git.userEmail = ${nixStringLiteral(`${options.username}@example.com`)};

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
