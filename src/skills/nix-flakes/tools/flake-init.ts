// tools.nix.flake.init implementation

import { join, resolve } from "node:path";
import { Tool } from "../../../core/types.js";
import { NixExecutor } from "../../../core/nix-executor.js";
import { FlakeInitOptions, ToolResult, successResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";
import { createFromTemplate, templateExists } from "./flake-template.js";

export function createFlakeInitTool(executor: NixExecutor): Tool {
  return {
    name: "nix.flake.init",
    description: "Initialize a new flake from a packaged template name or a template flake reference",
    parameters: {
      type: "object",
      properties: {
        template: {
          type: "string",
          description: "Packaged template name (for example rust-app) or template flake URL (github:user/repo#template, path:/dir)",
        },
        targetDir: { type: "string", description: "Target directory for the new flake" },
        overwrite: { type: "boolean", default: false, description: "Overwrite existing files (not supported)" },
      },
      required: ["template", "targetDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.flake.init", async (_span) => {
        const options = params as unknown as FlakeInitOptions;
        if (await templateExists(options.template)) {
          if (options.overwrite) {
            return {
              success: false,
              error: "overwrite is not supported; choose an empty target directory",
            };
          }
          const created = await createFromTemplate(options.template, options.targetDir);
          if (!created.success) return created;
          return successResult({
            ...created.data!,
            message: `flake initialized from packaged template ${options.template}`,
          });
        }
        const initialized = await executor.flakeInit(options);
        if (!initialized.success) return initialized;
        // The executor returns the command's stdout; pipeline outputs still
        // expect the resolved location (projectDir/flakePath), so report it
        // consistently with the packaged-template path.
        const targetDir = resolve(options.targetDir);
        return successResult({
          ...(initialized.data && typeof initialized.data === "object" ? initialized.data : { stdout: initialized.data }),
          targetDir,
          flakePath: join(targetDir, "flake.nix"),
        });
      });
    },
  };
}
