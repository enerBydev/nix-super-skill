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

// XDG_CONFIG_HOME deliberately differs from HOME/.config: OpenCode reads its
// global config from the XDG directory, so the installer must write there.
function xdgConfig(): string {
  return join(tempDir, "xdg-config");
}

function hostEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig(),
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

/**
 * Stop the server and wait until the process has actually exited. "close"
 * (not "exit") is used because it is also emitted when the spawn failed.
 */
async function stopServer(child: ChildProcess): Promise<void> {
  // No pid means the spawn itself failed: there is no process to wait for.
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolveClose) => child.once("close", () => resolveClose()));
  child.kill();
  await closed;
}

async function startServer(): Promise<RunningServer> {
  const child = spawn("opencode", ["serve", "--port", "0", "--hostname", "127.0.0.1"], {
    cwd: project,
    env: hostEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  // Parse complete lines only: a chunk can split the startup lines anywhere,
  // and a truncated password must never be accepted.
  let pending = "";
  let url: string | undefined;
  let password: string | undefined;
  try {
    await new Promise<void>((resolveReady, rejectReady) => {
      const timer = setTimeout(() => {
        void stopServer(child).then(() =>
          rejectReady(new Error("opencode serve did not start: " + output))
        );
      }, 60_000);
      const settle = (): void => {
        if (url === undefined || password === undefined) return;
        clearTimeout(timer);
        resolveReady();
      };
      const onData = (chunk: Buffer): void => {
        const text = chunk.toString();
        output += text;
        pending += text;
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          url ??= /http:\/\/[0-9.]+:[0-9]+/.exec(line)?.[0];
          password ??= /server password (\S+)\s*$/.exec(line)?.[1];
        }
        settle();
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", (error) => {
        clearTimeout(timer);
        rejectReady(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        rejectReady(new Error("opencode serve exited with " + code + ": " + output));
      });
    });
  } catch (error) {
    await stopServer(child);
    throw error;
  }
  return { url: url!, password: password!, child, output };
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

      const pluginDir = join(xdgConfig(), "opencode", "plugins", "nix-super-skill");
      expect(existsSync(join(pluginDir, "index.js"))).toBe(true);
      expect(existsSync(join(home, ".config", "opencode"))).toBe(false);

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
        if (server) await stopServer(server.child);
      }
    },
    120_000
  );
});
