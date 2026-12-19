import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BLOCK_MARKER,
  CONTROL_SENTINEL,
  PROJECT_SENTINEL,
  evaluateCodexPromptInput,
  parsePromptInput,
  promptInputText,
  runCodexInstructionProof,
} from "./lib/codex-instruction-proof.mjs";

// The real `codex debug prompt-input` output is a JSON array of message
// entries; content is an array of { type: "input_text", text } parts.
const promptInput = [
  { type: "additional_tools", id: "at_01", role: "developer", tools: [{ type: "namespace", name: "functions", tools: [] }] },
  {
    type: "message",
    id: "msg_01",
    role: "developer",
    content: [{ type: "input_text", text: "You are Codex, an agent based on GPT-6." }],
    internal_chat_message_metadata_passthrough: {},
  },
  {
    type: "message",
    id: "msg_02",
    role: "user",
    content: [
      {
        type: "input_text",
        text: "# AGENTS.md instructions for /tmp/project\n\n<INSTRUCTIONS>\n" + BLOCK_MARKER + "\n\n" + PROJECT_SENTINEL + "\n</INSTRUCTIONS>",
      },
      { type: "input_text", text: "<environment_context>\n  <cwd>/tmp/project</cwd>\n</environment_context>" },
    ],
    internal_chat_message_metadata_passthrough: {},
  },
  { type: "message", id: "msg_03", role: "user", content: [{ type: "input_text", text: "hello" }], internal_chat_message_metadata_passthrough: {} },
];

test("parsePromptInput accepts the real prompt-input shape", () => {
  assert.deepEqual(parsePromptInput(JSON.stringify(promptInput)), promptInput);
  // The real output is one line plus a trailing newline.
  assert.deepEqual(parsePromptInput(JSON.stringify(promptInput) + "\n"), promptInput);
});

test("parsePromptInput tolerates warnings printed around the JSON", () => {
  const output = 'WARNING: proceeding, even though we could not create PATH aliases\n' + JSON.stringify(promptInput);
  assert.deepEqual(parsePromptInput(output), promptInput);
});

test("parsePromptInput rejects empty and non-JSON output", () => {
  assert.throws(() => parsePromptInput(""), /no output/);
  assert.throws(() => parsePromptInput("not json"), /not JSON/);
});

test("promptInputText reads message content and text parts, not metadata", () => {
  const text = promptInputText(promptInput);
  assert.match(text, /You are Codex/);
  assert.match(text, new RegExp(BLOCK_MARKER));
  assert.match(text, new RegExp(PROJECT_SENTINEL));
  assert.match(text, /<environment_context>/);
  assert.doesNotMatch(text, /at_01|msg_01|internal_chat_message_metadata_passthrough/);
  assert.equal(promptInputText([{ content: "plain content" }]), "plain content");
  assert.equal(promptInputText(undefined), "");
});

test("evaluateCodexPromptInput passes when the block and project sentinel are present and the control is absent", () => {
  const verdict = evaluateCodexPromptInput(promptInput);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.blockPresent, true);
  assert.equal(verdict.projectSentinelPresent, true);
  assert.equal(verdict.controlSentinelPresent, false);
  assert.ok(verdict.textLength > 0);
});

test("evaluateCodexPromptInput fails when the managed block is missing", () => {
  const withoutBlock = promptInputText(promptInput).replace(BLOCK_MARKER, "");
  const verdict = evaluateCodexPromptInput(withoutBlock);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.blockPresent, false);
  assert.equal(verdict.projectSentinelPresent, true);
});

test("evaluateCodexPromptInput fails when the project sentinel is missing", () => {
  const verdict = evaluateCodexPromptInput(BLOCK_MARKER);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.projectSentinelPresent, false);
});

test("evaluateCodexPromptInput fails when the never-written control sentinel is present", () => {
  const verdict = evaluateCodexPromptInput(BLOCK_MARKER + "\n" + PROJECT_SENTINEL + "\n" + CONTROL_SENTINEL);
  assert.equal(verdict.ok, false);
  assert.equal(verdict.controlSentinelPresent, true);
});

test("strict mode turns a missing Codex CLI into FAIL instead of SKIP", async () => {
  const missing = "codex-command-that-does-not-exist";
  const lenient = await runCodexInstructionProof({ codex: missing, cli: "/nonexistent/x.js" });
  assert.equal(lenient.status, "SKIP");
  assert.equal(lenient.failures, 0);
  assert.equal(lenient.skips, 1);
  assert.match(lenient.checks[0].detail, /not installed/);

  const strict = await runCodexInstructionProof({ codex: missing, cli: "/nonexistent/x.js", strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
  assert.equal(strict.skips, 0);
});

test("strict mode turns a missing build output into FAIL instead of SKIP", async () => {
  const missing = "/nonexistent/nix-super-skill-cli.js";
  const lenient = await runCodexInstructionProof({ codex: process.execPath, cli: missing });
  assert.equal(lenient.status, "SKIP");
  assert.match(lenient.checks[0].detail, /missing .*run npm run build/);

  const strict = await runCodexInstructionProof({ codex: process.execPath, cli: missing, strict: true });
  assert.equal(strict.status, "FAIL");
  assert.equal(strict.failures, 1);
});
