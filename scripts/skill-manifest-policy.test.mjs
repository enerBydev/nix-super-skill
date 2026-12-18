import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HOST_NAME_EXPECTATIONS,
  SKILL_MARKDOWN_MAX_BYTES,
  TOOL_INVENTORY,
  canonicalToolForExample,
  dottedNameInInventory,
  dottedToolExamples,
  geminiToolExamples,
  hostToolName,
  liveToolInventory,
  nixToolExamples,
  parseHostNameTable,
  parseSkillFrontmatter,
  skillMarkdownPath,
  validateSkillManifest,
  validateSkillMarkdown,
} from "./skill-manifest-policy.mjs";

/** The real, shipped SKILL.md: policy fixtures must be the document agents actually read. */
const realSkillMarkdown = readFileSync(skillMarkdownPath, "utf8");

function hostTableLines(markdown = realSkillMarkdown) {
  return markdown.split(/\r?\n/).filter((line) => /^\|\s*(Host|Codex|OpenCode|Claude)/i.test(line));
}

function withoutHostRow(label) {
  return realSkillMarkdown
    .split(/\r?\n/)
    .filter((line) => !(line.startsWith("|") && line.includes(label)))
    .join("\n");
}

function input() {
  return {
    skillManifest: { version: "0.2.2", description: "Nix skill. Read USAGE.md for the agent contract." },
    packageManifest: {
      version: "0.2.2",
      files: ["dist", ".opencode/skill/nix-super-skill/USAGE.md", skillMarkdownPath],
    },
    usageExists: true,
    skillMarkdown: realSkillMarkdown,
  };
}

test("accepts a synchronized, packaged usage contract and the real SKILL.md", () => {
  assert.deepEqual(validateSkillManifest(input()), []);
  assert.deepEqual(validateSkillMarkdown(realSkillMarkdown), []);
});

test("static tool inventory matches the Tool definitions under src/skills", () => {
  assert.deepEqual([...TOOL_INVENTORY].sort(), liveToolInventory());
});

test("parses only the host naming table rows, not prose", () => {
  const rows = parseHostNameTable(realSkillMarkdown);
  assert.equal(rows.length, HOST_NAME_EXPECTATIONS.length);
  assert.deepEqual(
    rows.map((cells) => cells[0]),
    HOST_NAME_EXPECTATIONS.map(({ label }) => label)
  );
  assert.deepEqual(parseHostNameTable("Codex uses nix.eval and OpenCode uses nix-super-skill_nix_eval."), []);
});

test("host naming rows resolve to real tools for every host", () => {
  const hosts = ["codex", "opencode", "opencode-codemode", "claude-code", "gemini"];
  assert.deepEqual(
    hosts.map((host) => hostToolName("nix.eval", host)),
    [
      "nix.eval",
      "nix-super-skill_nix_eval",
      'tools["nix-super-skill"].nix_eval',
      "mcp__nix-super-skill__nix_eval",
      "mcp_nix-super-skill_nix.eval",
    ]
  );
  for (const host of hosts) {
    const example = hostToolName("nix.eval", host).match(/nix_[a-z0-9_]+/)?.[0];
    if (example) assert.equal(canonicalToolForExample(example), "nix.eval");
  }
  // Gemini keeps the dotted tool name, so its FQN maps back without flattening.
  assert.equal(canonicalToolForExample("mcp_nix-super-skill_nix.eval"), "nix.eval");
  assert.throws(() => hostToolName("nix.eval", "unknown-host"));
});

test("deleting any single host row fails even though nix.eval appears elsewhere", () => {
  assert.ok((realSkillMarkdown.match(/nix\.eval/g) ?? []).length > 1, "fixture must mention nix.eval outside the table");
  for (const { label } of HOST_NAME_EXPECTATIONS) {
    const errors = validateSkillMarkdown(withoutHostRow(label));
    assert.ok(
      errors.some((error) => error.includes(label)),
      `removing the ${label} row must fail: ${JSON.stringify(errors)}`
    );
  }
});

test("a table-less prose version fails", () => {
  const prose = realSkillMarkdown
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("|"))
    .join("\n")
    .concat(
      "\nCodex uses nix.eval, OpenCode uses nix-super-skill_nix_eval, Code Mode uses tools[\"nix-super-skill\"].nix_eval and Claude Code uses mcp__nix-super-skill__nix_eval (expected).\n"
    );
  const errors = validateSkillMarkdown(prose);
  for (const { label } of HOST_NAME_EXPECTATIONS) {
    assert.ok(errors.some((error) => error.includes(label)), label);
  }
});

test("a row with the right tool but the wrong host label fails", () => {
  const swapped = realSkillMarkdown.replace("| Codex / generic MCP |", "| Some other host |");
  assert.ok(validateSkillMarkdown(swapped).some((error) => error.includes("Codex / generic MCP")));
});

test("an unverified host row must say expected", () => {
  // A synthetic, otherwise-valid document isolates the rule: the fixture is
  // proven valid first, so the only error after a mutation is the one under test.
  const fixture =
    [
      "---",
      "name: nix-super-skill",
      "description: fixture",
      "---",
      "",
      "| Host | `nix.eval` appears as |",
      "|------|----------------------|",
      ...HOST_NAME_EXPECTATIONS.map(
        ({ host, label, verified }) =>
          `| ${label} | ${hostToolName("nix.eval", host)}${verified ? "" : " (expected, not verified here)"} |`
      ),
    ].join("\n") + "\n";
  assert.deepEqual(validateSkillMarkdown(fixture), [], "the synthetic fixture must be valid before mutation");
  for (const { label, verified } of HOST_NAME_EXPECTATIONS.filter((entry) => !entry.verified)) {
    const row = fixture.split("\n").find((line) => line.startsWith(`| ${label} |`));
    assert.ok(row, `fixture must have a ${label} row`);
    const claimed = fixture.replace(row, row.replace(" (expected, not verified here)", ""));
    const errors = validateSkillMarkdown(claimed);
    assert.ok(
      errors.some((error) => error.includes(label) && error.includes("must say expected")),
      `removing expected from the ${label} row must fail with its own error: ${JSON.stringify(errors)}`
    );
  }
});

test("extracts unique underscore examples from markdown", () => {
  assert.deepEqual(nixToolExamples("nix_develop and nix_develop, nix-super-skill_nix_eval"), [
    "nix_develop",
    "nix_eval",
  ]);
});

test("extracts Gemini fully qualified examples the dotted extractor misses", () => {
  const markdown = "mcp_nix-super-skill_nix.eval and mcp_nix-super-skill_nix.eval, mcp_nix-super-skill_nix.bogus";
  assert.deepEqual(geminiToolExamples(markdown), [
    "mcp_nix-super-skill_nix.eval",
    "mcp_nix-super-skill_nix.bogus",
  ]);
  // Unchanged: the leading underscore is a word character, so the dotted
  // extractor still ignores these examples.
  assert.deepEqual(dottedToolExamples(markdown), []);
});

test("validates Gemini fully qualified examples against the inventory", () => {
  const bogus = realSkillMarkdown.replace("mcp_nix-super-skill_nix.eval", "mcp_nix-super-skill_nix.bogus");
  const errors = validateSkillMarkdown(bogus);
  assert.ok(
    errors.some(
      (error) => error.includes("mcp_nix-super-skill_nix.bogus") && error.includes("not in the tool inventory")
    ),
    JSON.stringify(errors)
  );
  assert.ok(
    !validateSkillMarkdown(realSkillMarkdown).some((error) => error.includes("mcp_nix-super-skill_nix.eval"))
  );
});

test("renaming a dotted example to a nonexistent tool fails", () => {
  for (const name of ["nix.develop", "nix.option", "nix.knowledge.query", "nix.flake.show"]) {
    assert.ok(realSkillMarkdown.includes(name), `fixture must include ${name}`);
    const renamed = realSkillMarkdown.replaceAll(name, "nix.frobnicate");
    assert.ok(
      validateSkillMarkdown(renamed).some((error) => error.includes("nix.frobnicate")),
      `renaming ${name} must fail`
    );
  }
});

test("dotted examples accept real wildcards and reject fake ones", () => {
  assert.deepEqual(dottedToolExamples("nix.eval and nix.devenv.* but not nix-super-skill_nix_eval"), [
    "nix.eval",
    "nix.devenv.*",
  ]);
  assert.ok(dottedNameInInventory("nix.devenv.*"));
  assert.ok(dottedNameInInventory("nix.knowledge.query"));
  assert.ok(!dottedNameInInventory("nix.frobnicate"));
  assert.ok(!dottedNameInInventory("nix.devenv.frobnicate"));
  assert.ok(validateSkillMarkdown(realSkillMarkdown + "\nCall nix.frobnicate.\n").some((e) => e.includes("nix.frobnicate")));
});

test("rejects underscore examples that name no real tool", () => {
  const errors = validateSkillMarkdown(realSkillMarkdown + "\nCall nix_frobnicate for this.\n");
  assert.ok(errors.some((error) => error.includes("nix_frobnicate")));
});

test("rejects the CLI-first instruction", () => {
  const errors = validateSkillMarkdown(realSkillMarkdown + "\nPrefer the `nix` CLI for ordinary Nix work.\n");
  assert.ok(errors.some((error) => error.includes("must not tell agents")));
});

test("enforces the SKILL.md size budget on the real file", () => {
  assert.ok(Buffer.byteLength(realSkillMarkdown, "utf8") <= SKILL_MARKDOWN_MAX_BYTES);
  const oversized = realSkillMarkdown + "\n" + "x".repeat(SKILL_MARKDOWN_MAX_BYTES);
  assert.ok(validateSkillMarkdown(oversized).some((error) => error.includes("over the")));
});

test("rejects a missing USAGE.md file", () => {
  const manifest = input();
  manifest.usageExists = false;
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must exist")));
});

test("rejects a stale skill version", () => {
  const manifest = input();
  manifest.skillManifest.version = "0.1.0";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("version must match")));
});

test("rejects a manifest that does not point to USAGE.md", () => {
  const manifest = input();
  manifest.skillManifest.description = "Nix skill";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must point to USAGE.md")));
});

test("rejects a package that omits USAGE.md", () => {
  const manifest = input();
  manifest.packageManifest.files = ["dist"];
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("must include")));
});

test("rejects a package that omits SKILL.md", () => {
  const manifest = input();
  manifest.packageManifest.files = ["dist", ".opencode/skill/nix-super-skill/USAGE.md"];
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("SKILL.md")));
});

test("rejects a missing SKILL.md file", () => {
  const manifest = input();
  manifest.skillMarkdown = undefined;
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("SKILL.md must exist")));
});

test("rejects SKILL.md without frontmatter", () => {
  const manifest = input();
  manifest.skillMarkdown = "# Nix Super Skill\n\nNo frontmatter here.\n";
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("frontmatter")));
});

test("rejects SKILL.md frontmatter with a different name", () => {
  const manifest = input();
  manifest.skillMarkdown = realSkillMarkdown.replace("name: nix-super-skill", "name: other-skill");
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("name must be")));
});

test("rejects SKILL.md frontmatter with an empty description", () => {
  const manifest = input();
  manifest.skillMarkdown = '---\nname: nix-super-skill\ndescription: ""\n---\n';
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("description must be non-empty")));
});

test("validateSkillManifest forwards a custom tool inventory", () => {
  const manifest = input();
  manifest.toolInventory = TOOL_INVENTORY.filter((name) => name !== "nix.develop");
  assert.ok(validateSkillManifest(manifest).some((error) => error.includes("nix.develop")));
});

test("parses frontmatter only from the start of the document", () => {
  assert.equal(parseSkillFrontmatter(realSkillMarkdown)?.name, "nix-super-skill");
  assert.equal(parseSkillFrontmatter("# Title\n\n---\nname: nix-super-skill\n---\n"), undefined);
  assert.equal(parseSkillFrontmatter("---\nname: [unclosed\n---\n"), undefined);
});