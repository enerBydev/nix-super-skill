// Host-level check for the installed OpenCode activation plugin: runs a real
// install into an isolated HOME, starts `opencode serve`, and asserts that the
// plugin loaded and attached the skill to a Nix prompt. No LLM call is made:
// the prompt is enqueued with resume:false, so the plugin's prompt hook runs
// but the agent turn does not.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..", "..");
const cli = join(root, "dist", "cli.js");
const opencodeAvailable = spawnSync("opencode", ["--version"], { stdio: "ignore" }).status === 0;

let tempDir: string;
let home: string;
let project: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "opencode-plugin-host-"));
  home = join(tempDir, "home");
  project = join(tempDir, "project");
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function hostEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
}

interface RunningServer {
  url: string;
  password: string;
  child: ChildProcess;
  output: string;
}

async function startServer(): Promise<RunningServer> {
  const child = spawn("opencode", ["serve", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: project,
    env: hostEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    const timer = setTimeout(() => rejectUrl(new Error("opencode serve did not start: " + output)), 60_000);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      const match = /http:\/\/[0-9.]+:[0-9]+/.exec(output);
      if (match && /server password/.test(output)) {
        clearTimeout(timer);
        resolveUrl(match[0]);
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectUrl(new Error("opencode serve exited with " + code + ": " + output));
    });
  });
  const password = /server password (\S+)/.exec(output)![1]!;
  return { url, password, child, output };
}

async function api(server: RunningServer, method: string, path: string, body?: unknown): Promise<any> {
  const response = await fetch(server.url + path, {
    method,
    headers: {
      authorization: "Basic " + Buffer.from("opencode:" + server.password).toString("base64"),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(method + " " + path + " returned " + response.status + ": " + (await response.text()));
  return response.json();
}

describe("installed OpenCode activation plugin", () => {
  it.skipIf(!opencodeAvailable)(
    "loads from the installed plugins directory and attaches the skill to a Nix prompt",
    async () => {
      expect(existsSync(cli)).toBe(true);
      execFileSync(process.execPath, [cli, "install"], { cwd: project, env: hostEnv(), encoding: "utf8" });

      const pluginDir = join(home, ".config", "opencode", "plugins", "nix-super-skill");
      expect(existsSync(join(pluginDir, "index.js"))).toBe(true);

      let server: RunningServer | undefined;
      try {
        server = await startServer();
        const created = await api(server, "POST", "/api/session", { title: "plugin host check" });
        const sessionID = created.data.id as string;
        // resume:false enqueues the prompt without starting an agent turn, so
        // the plugin's prompt hook runs with no model call.
        const prompt = await api(server, "POST", `/api/session/${sessionID}/prompt`, {
          text: "nix build .#hello",
          resume: false,
        });
        const skills = (prompt.data.payload.skills ?? []).map((skill: { id: string }) => skill.id);
        expect(skills).toContain("nix-super-skill");

        const log = await readFile(join(home, ".local", "share", "opencode", "log", "opencode.log"), "utf8");
        expect(log).toContain("loading plugin");
        expect(log).toContain(pluginDir);
      } finally {
        server?.child.kill();
      }
    },
    120_000
  );
});
