import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CONTROL_PROMPT,
  NIX_PROMPT,
  SKILL_ID,
  attachedSkillText,
  attachedSkills,
  createServeOutputParser,
  evaluateControlPrompt,
  evaluateNixPrompt,
  listedSkillIDs,
  listsSkill,
  mcpServerConnected,
  mcpServerStatus,
  pollMcpConnection,
  pollSkillListed,
  promptPayload,
  skillBodyExcerpt,
  skillID,
} from "./lib/opencode-plugin-proof.mjs";

const mcpResponse = (status) => ({ location: {}, data: [{ name: SKILL_ID, status }] });
const skillResponse = (ids) => ({ location: {}, data: ids.map((id) => ({ id, name: id })) });
const promptResponse = (skills) => ({ data: { payload: skills === undefined ? { text: "hello" } : { text: "hello", skills } } });

test("startup parser reassembles lines split across chunks", () => {
  const parser = createServeOutputParser();
  parser.push(Buffer.from("server listening on http://127.0.0.1:40"));
  assert.equal(parser.ready, false);
  parser.push(Buffer.from("97\nserver password s3cr"));
  assert.equal(parser.ready, false);
  assert.equal(parser.url, "http://127.0.0.1:4097");
  parser.push(Buffer.from("et\n"));
  assert.equal(parser.ready, true);
  assert.equal(parser.password, "s3cret");
});

test("startup parser ignores unrelated lines", () => {
  const parser = createServeOutputParser().push(Buffer.from("booting\nnoise 123\n"));
  assert.equal(parser.ready, false);
});

test("promptPayload unwraps the documented response shapes", () => {
  assert.deepEqual(promptPayload({ data: { payload: { text: "a" } } }), { text: "a" });
  assert.deepEqual(promptPayload({ payload: { text: "b" } }), { text: "b" });
  assert.deepEqual(promptPayload({ data: { text: "c" } }), { text: "c" });
  assert.deepEqual(promptPayload(undefined), {});
});

test("attachedSkills tolerates a missing or malformed skills field", () => {
  assert.deepEqual(attachedSkills(promptResponse(undefined)), []);
  assert.deepEqual(attachedSkills(promptResponse("nope")), []);
  assert.equal(attachedSkills(promptResponse([{ id: SKILL_ID }])).length, 1);
});

test("skillID accepts string and object entries", () => {
  assert.equal(skillID(SKILL_ID), SKILL_ID);
  assert.equal(skillID({ id: SKILL_ID }), SKILL_ID);
  assert.equal(skillID({ name: "no id" }), undefined);
  assert.equal(skillID(undefined), undefined);
});

test("attachedSkillText returns expanded text and never invents a body for an id", () => {
  assert.equal(attachedSkillText(promptResponse([{ id: SKILL_ID, text: "expanded body" }])), "expanded body");
  assert.equal(attachedSkillText(promptResponse([{ id: SKILL_ID, content: "content body" }])), "content body");
  assert.equal(attachedSkillText(promptResponse([{ id: SKILL_ID }])), "");
  assert.equal(attachedSkillText(promptResponse([{ id: "other", text: "other body" }])), "");
});

test("evaluateNixPrompt requires both the id and the body marker", () => {
  const marker = "For Nix work, call a Nix tool";
  const idOnly = evaluateNixPrompt(promptResponse([{ id: SKILL_ID }]), { bodyMarker: marker });
  assert.equal(idOnly.idAttached, true);
  assert.equal(idOnly.bodyAttached, false);
  assert.equal(idOnly.ok, false);

  const full = evaluateNixPrompt(promptResponse([{ id: SKILL_ID, text: marker + " and more" }]), { bodyMarker: marker });
  assert.equal(full.ok, true);
  assert.equal(full.textLength, marker.length + " and more".length);

  const wrongBody = evaluateNixPrompt(promptResponse([{ id: SKILL_ID, text: "unrelated" }]), { bodyMarker: marker });
  assert.equal(wrongBody.ok, false);

  const missing = evaluateNixPrompt(promptResponse(undefined), { bodyMarker: marker });
  assert.deepEqual([missing.ok, missing.idAttached, missing.bodyAttached], [false, false, false]);

  const stringEntry = evaluateNixPrompt(promptResponse([SKILL_ID]), { bodyMarker: marker });
  assert.deepEqual([stringEntry.idAttached, stringEntry.bodyAttached], [true, false]);
});

test("evaluateControlPrompt rejects any attachment of the skill", () => {
  assert.equal(evaluateControlPrompt(promptResponse(undefined)).ok, true);
  assert.equal(evaluateControlPrompt(promptResponse([{ id: "other" }])).ok, true);
  const attached = evaluateControlPrompt(promptResponse([{ id: SKILL_ID, text: "x" }]));
  assert.equal(attached.ok, false);
  assert.equal(attached.attached, true);
});

test("control prompt is clearly non-Nix and the Nix prompt is Nix", () => {
  assert.doesNotMatch(CONTROL_PROMPT, /\bnix\b/i);
  assert.match(NIX_PROMPT, /\bnix\b/i);
});

test("MCP status helpers cover connected, pending, failed, string and absent", () => {
  assert.equal(mcpServerStatus(mcpResponse({ status: "connected" })), "connected");
  assert.equal(mcpServerConnected(mcpResponse({ status: "connected" })), true);
  assert.equal(mcpServerConnected(mcpResponse({ status: "pending" })), false);
  assert.equal(mcpServerStatus(mcpResponse({ status: "failed", error: "Request timed out" })), "failed");
  assert.equal(mcpServerStatus(mcpResponse("connected")), "connected");
  assert.equal(mcpServerStatus({ data: [] }), undefined);
  assert.equal(mcpServerConnected({ data: [{ name: "other", status: { status: "connected" } }] }), false);
  assert.equal(mcpServerConnected(undefined), false);
});

test("skill list helpers read ids and match the skill", () => {
  assert.deepEqual(listedSkillIDs(skillResponse(["opencode", SKILL_ID])), ["opencode", SKILL_ID]);
  assert.equal(listsSkill(skillResponse(["opencode", SKILL_ID])), true);
  assert.equal(listsSkill(skillResponse(["opencode"])), false);
  assert.deepEqual(listedSkillIDs({ data: "nope" }), []);
});

test("skillBodyExcerpt strips frontmatter and skips headings", () => {
  const markdown = "---\nname: x\ndescription: y\n---\n# Title\n\nFor Nix work, call a tool first.\n";
  assert.equal(skillBodyExcerpt(markdown), "For Nix work, call a tool first.");
  assert.equal(skillBodyExcerpt("# only headings\n"), undefined);
  assert.equal(skillBodyExcerpt(undefined), undefined);
});

test("pollMcpConnection waits for the lazy connection", async () => {
  const statuses = [{ status: "pending" }, { status: "pending" }, { status: "connected" }];
  let calls = 0;
  const result = await pollMcpConnection(async () => mcpResponse(statuses[Math.min(calls++, statuses.length - 1)]), {
    // Generous on purpose: the success path must not depend on wall-clock speed.
    timeoutMs: 60_000,
    intervalMs: 0,
  });
  assert.equal(result.connected, true);
  assert.equal(result.lastStatus, "connected");
  assert.equal(calls, 3);
});

test("pollMcpConnection is bounded and reports the last status", async () => {
  let calls = 0;
  const result = await pollMcpConnection(async () => (calls++, mcpResponse({ status: "pending" })), {
    timeoutMs: 0,
    intervalMs: 0,
  });
  assert.equal(result.connected, false);
  assert.equal(result.lastStatus, "pending");
  assert.equal(calls, 1);
});

test("pollSkillListed waits for the skill API to register the skill", async () => {
  const lists = [["opencode"], ["opencode"], ["opencode", SKILL_ID]];
  let calls = 0;
  const result = await pollSkillListed(async () => skillResponse(lists[Math.min(calls++, lists.length - 1)]), {
    // Generous on purpose: the success path must not depend on wall-clock speed.
    timeoutMs: 60_000,
    intervalMs: 0,
  });
  assert.equal(result.listed, true);
  assert.deepEqual(result.lastIDs, ["opencode", SKILL_ID]);
  assert.equal(calls, 3);
});

test("pollSkillListed is bounded and reports the last ids", async () => {
  const result = await pollSkillListed(async () => skillResponse(["opencode"]), { timeoutMs: 0, intervalMs: 0 });
  assert.equal(result.listed, false);
  assert.deepEqual(result.lastIDs, ["opencode"]);
});
