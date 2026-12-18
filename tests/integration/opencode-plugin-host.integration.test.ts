// Host-level check for the installed OpenCode activation plugin. The proof
// itself lives in scripts/lib/opencode-plugin-proof.mjs so the standalone
// script, the host matrix and this test cannot drift apart. It runs a real
// install into an isolated HOME, starts `opencode serve`, and asserts that the
// plugin loaded and attached the skill (id and expanded body) to a Nix prompt
// while a control prompt got nothing. No LLM call is made: prompts are
// enqueued with resume:false, so the prompt hook runs but no agent turn starts.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONTROL_PROMPT,
  NIX_PROMPT,
  SKILL_ID,
  runOpenCodePluginProof,
} from "../../scripts/lib/opencode-plugin-proof.mjs";

const root = resolve(import.meta.dirname, "..", "..");
const cli = join(root, "dist", "cli.js");
const opencodeAvailable = spawnSync("opencode", ["--version"], { stdio: "ignore" }).status === 0;

describe("installed OpenCode activation plugin", () => {
  it.skipIf(!opencodeAvailable || !existsSync(cli))(
    "loads from the installed plugins directory, attaches the skill body to a Nix prompt, and leaves a control prompt alone",
    async () => {
      const lines: string[] = [];
      const summary = await runOpenCodePluginProof({
        root,
        report: (host, layer, status, detail) => lines.push(`${status} ${host} / ${layer}: ${detail}`),
      });
      const context = lines.join("\n");
      expect(summary.failures, context).toBe(0);
      expect(summary.status, context).toBe("PASS");
      const evidence = summary.evidence;
      expect(evidence, context).toBeDefined();

      // The plugin loaded from the installed plugins directory, not some other copy.
      expect(evidence.logLoadedPlugin, context).toBe(true);

      // Nix prompt: the id AND the expanded SKILL.md body are attached.
      expect(evidence.nixPrompt.ids, context).toContain(SKILL_ID);
      expect(evidence.nixPrompt.idAttached, context).toBe(true);
      expect(evidence.nixPrompt.bodyAttached, context).toBe(true);
      expect(evidence.nixPrompt.textLength, context).toBeGreaterThan(0);
      expect(evidence.bodyMarker, context).toBeTruthy();

      // Control prompt: a clearly non-Nix prompt must not attach the skill.
      expect(evidence.controlPrompt.ids, context).not.toContain(SKILL_ID);
      expect(evidence.controlPrompt.attached, context).toBe(false);

      // The MCP server is connected (polled with a bounded timeout, not asserted immediately).
      expect(evidence.mcp.connected, context).toBe(true);

      // The skill API lists the skill.
      expect(evidence.skillList.listed, context).toBe(true);
      expect(evidence.skillList.ids, context).toContain(SKILL_ID);
    },
    // Generous on purpose: install + server startup + MCP handshake are all
    // bounded inside the proof, but a loaded CI/dev machine can be slow.
    600_000
  );
});
