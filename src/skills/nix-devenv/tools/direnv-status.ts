// tools.nix.direnv.status implementation

import { execFile } from "child_process";
import { access, stat } from "fs/promises";
import { join, resolve } from "path";
import { Tool, ToolResult, errorResult, successResult } from "../../../core/types.js";
import { withSpan } from "../../../core/tracing.js";

const DIRENV_HINT =
  "direnv is not installed: install it from https://direnv.net, hook it into your shell (for example eval \"$(direnv hook bash)\"), and pair it with nix-direnv so flake devShells are cached. Then run `direnv allow` yourself in the project directory.";

interface DirenvRun {
  ok: boolean;
  missing: boolean;
  stdout: string;
  stderr: string;
}

interface Trust {
  /** null means no trust conclusion could be drawn. */
  allowed: boolean | null;
  source: string;
}

function runDirenv(args: string[], cwd?: string): Promise<DirenvRun> {
  return new Promise((resolveRun) => {
    execFile("direnv", args, { cwd, timeout: 10000, encoding: "utf8" }, (error, stdout, stderr) => {
      resolveRun({
        ok: error === null,
        missing: error !== null && (error as NodeJS.ErrnoException).code === "ENOENT",
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
      });
    });
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * direnv's AllowStatus enum: 0 = allowed, 1 = not allowed, 2 = denied.
 * Any other number is unknown and must never be reported as allowed.
 */
function trustFromEnum(value: number, source: string): Trust {
  if (value === 0) return { allowed: true, source };
  if (value === 1 || value === 2) return { allowed: false, source };
  return { allowed: false, source: `${source} (unknown allowed value ${value})` };
}

/** Read the trust state from direnv status output; .envrc is never executed. */
function parseAllowed(run: DirenvRun): Trust | undefined {
  // direnv status may exit non-zero for an untrusted RC, so parse the JSON
  // whenever it looks like JSON instead of requiring exit code 0.
  const stdout = run.stdout.trim();
  if (stdout.startsWith("{")) {
    try {
      const parsed = JSON.parse(stdout) as { state?: { foundRC?: { allowed?: unknown } | null } };
      const foundRC = parsed.state?.foundRC;
      // foundRC null means direnv found no RC: no trust conclusion.
      if (foundRC === null) return { allowed: null, source: "direnv status --json" };
      const raw = foundRC?.allowed;
      // Current direnv emits the numeric enum; keep boolean support for forks.
      if (typeof raw === "boolean") return { allowed: raw, source: "direnv status --json" };
      if (typeof raw === "number") return trustFromEnum(raw, "direnv status --json");
    } catch {
      // Older direnv versions have no --json; fall through to the text output.
    }
  }
  // The text output is `Found RC allowed <true|false|0|1|2>`. Only the known
  // enum values get a plain source; any other number is explicitly unknown.
  const match = /Found RC allowed (true|false|\d+)/.exec(`${run.stdout}\n${run.stderr}`);
  if (match) {
    const value = match[1]!;
    if (value === "true") return { allowed: true, source: "direnv status" };
    if (value === "false") return { allowed: false, source: "direnv status" };
    const numeric = Number(value);
    if (numeric === 0 || numeric === 1 || numeric === 2) return trustFromEnum(numeric, "direnv status");
    return { allowed: false, source: `direnv status (unknown allowed value ${value})` };
  }
  return undefined;
}

export function createDirenvStatusTool(): Tool {
  return {
    name: "nix.direnv.status",
    description: "Report direnv availability and version, .envrc presence in projectDir, and whether it appears allowed; never executes .envrc",
    parameters: {
      type: "object",
      properties: {
        projectDir: { type: "string", description: "Project directory to inspect" },
      },
      required: ["projectDir"],
      additionalProperties: false,
    },
    execute: async (params: Record<string, unknown>): Promise<ToolResult> => {
      return withSpan("tool.nix.direnv.status", async (_span) => {
        const options = params as { projectDir?: string };
        if (typeof options.projectDir !== "string" || options.projectDir.trim() === "") {
          return errorResult("projectDir must be a non-empty string");
        }
        const projectDir = resolve(options.projectDir);
        const envrcPath = join(projectDir, ".envrc");
        const envrcExists = await exists(envrcPath);
        const summary = { projectDir, envrcPath, envrcExists };

        const versionRun = await runDirenv(["version"]);
        if (versionRun.missing) {
          return successResult({
            ...summary,
            installed: false,
            version: null,
            allowed: null,
            hint: DIRENV_HINT,
          });
        }

        const version = versionRun.ok ? versionRun.stdout.trim() || null : null;
        const hints: string[] = [];
        if (!versionRun.ok) {
          hints.push(`direnv is on PATH but \`direnv version\` failed: ${(versionRun.stderr || versionRun.stdout).trim()}`);
        }

        let allowed: boolean | null = null;
        let allowedSource: string | undefined;
        if (!envrcExists) {
          hints.push(`No .envrc in ${projectDir}; create one with nix.direnv.generate.`);
        } else if (await isDirectory(projectDir)) {
          let parsed = parseAllowed(await runDirenv(["status", "--json"], projectDir));
          if (parsed === undefined) parsed = parseAllowed(await runDirenv(["status"], projectDir));
          if (parsed) {
            allowed = parsed.allowed;
            allowedSource = parsed.source;
          }
          if (allowed === false && allowedSource?.includes("unknown allowed value")) {
            hints.push("direnv reported an unrecognized trust value; run `direnv status` in the project directory before trusting it.");
          } else if (allowed === false) {
            hints.push("direnv does not trust this .envrc yet: review it, then run `direnv allow` yourself (this tool never runs it).");
          } else if (allowed === null) {
            hints.push("Could not determine whether .envrc is allowed; run `direnv status` in the project directory.");
          }
        }

        return successResult({
          ...summary,
          installed: true,
          version,
          allowed,
          ...(allowedSource ? { allowedSource } : {}),
          ...(hints.length ? { hint: hints.join(" ") } : {}),
        });
      });
    },
  };
}