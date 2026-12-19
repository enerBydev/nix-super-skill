# Host Support and Execution Matrix

This page records what has actually been executed for each host, by layer. It is
evidence, not a promise of universal native support.

Layers:

- **Discovery** — the host finds the integration configuration (MCP server entry,
  skill, or extension).
- **Instructions** — the host loads instruction files or a skill manifest so the
  agent knows how to use the tools.
- **MCP** — the host establishes the MCP connection with the server.
- **Tools** — the host lists tools and invokes them.
- **Hooks / slash commands** — host-specific lifecycle hooks or slash commands.

## Status vocabulary

| Status | Meaning |
|--------|---------|
| **Validated** | Executed with evidence: a deterministic check or a recorded agent session. |
| **Blocked** | An attempt was made, but an external condition (trust, credentials, provider errors) prevented the layer from completing. |
| **Generated, not tested** | The installer generated the host's documented configuration or files, but the host never loaded or executed them. |
| **Not tested** | No attempt or no evidence yet. |
| **N/A** | The layer does not apply to that host. |

## Matrix

| Host | Discovery | Instructions | MCP | Tools | Hooks / slash commands | Skill activation |
|------|-----------|--------------|-----|-------|------------------------|------------------|
| Generic MCP stdio client | N/A (manual stdio config) | N/A | Validated | Validated | N/A | N/A - the MCP client decides whether and how to surface a skill |
| OpenCode | Validated | Validated (skill expanded on plugin attach; AGENTS.md not exercised) | Validated (agent session + deterministic proof) | Validated (agent session) | Validated (plugin load + prompt hook; deterministic proof) | **Deterministic attachment**: the activation plugin's `prompt` hook attaches the skill body to Nix-related prompts (validated by the CI proof). The proof proves attachment, not that the model calls a tool |
| Claude Code | Validated (registration) | Not tested (managed `CLAUDE.md` block and command files generated) | Validated (MCP connect with seeded trust and raised timeout; untrusted dirs stay Pending approval; the 30 s default can time out, see #184) | Not tested | Not tested (files generated; adapter verified) | **Model-decided**: instructions, generated command files and an opt-in `UserPromptSubmit` hook adapter (host invocation not tested) can steer the model, but whether it calls a tool is not proven |
| Codex | Validated | Validated (instruction loading: the managed `AGENTS.md` block and a project `AGENTS.md` sentinel are model-visible in `codex debug prompt-input`; model behavior not tested) | Validated | Validated | N/A | **Model-decided**: the managed `AGENTS.md` block is an instruction only; loading it is validated, but whether the model follows it or calls a tool is not proven |
| Gemini | Validated (`agy mcp list` reads the installed registration) | Generated, not tested | Not tested (connecting needs an authenticated agy session) | Not tested | N/A (no hook shipped) | **Model-decided**: discovery injects only the skill name and description; the model must call `activate_skill` and the user confirms. Generated, not tested, and the tool FQN is expected, never verified |

Tested on 2026-12-09 with Node.js v24.22.3, Nix 2.35.6, OpenCode v2.4.3,
Claude Code 2.1.337, and codex-cli 0.167.2. The legacy Gemini CLI was not
installed system-wide; it was exercised from an isolated npm prefix. On
2026-12-19 `agy` 1.6.1 was exercised for MCP registration only:
with an isolated `HOME`, `agy mcp list` read the installer's entry from
`~/.gemini/config/mcp_config.json`. Every other Gemini cell is generated
configuration only: no authenticated agy session was run, so skill discovery,
`GEMINI.md` loading and the MCP connection are unverified.
OpenCode plugin discovery and loading were re-checked on 2026-12-13 with
OpenCode v2.4.3 in an isolated `HOME`, and the deterministic activation proof
was executed on 2026-12-18 with the same version. The deterministic Claude Code
host proof was executed on 2026-12-19 with Claude Code 2.1.337, and the
deterministic Codex instruction-loading proof was executed on 2026-12-19 with
codex-cli 0.167.2. Versions matter: host behavior changes between releases.

## Deterministic vs model-decided

No host can force a model to call a tool. The strongest host-level guarantee is
a combination of:

1. **Presence and discovery** - the skill files and the MCP server entry are
   installed where the host looks for them.
2. **A tool-first instruction** - `SKILL.md`, the managed `AGENTS.md` /
   `CLAUDE.md` block, and the MCP server instructions tell the agent to call a
   `nix.*` tool before the `nix` CLI.
3. **Deterministic attachment** - where the host exposes a hook, the skill body
   can be attached to a matching prompt without a model call. The OpenCode
   activation plugin does this, and the CI proof asserts it.
4. **An optional opt-in guard** - a host hook can add a reminder, but it stays
   advisory and is off unless the user enables it.

Everything after that is **model-decided**: whether the model actually calls
`nix.eval` instead of running `nix eval`, and whether it reads `USAGE.md`
before a mutating tool. No host-level test can prove that, because it requires a
model turn. The recorded agent sessions in this matrix are evidence, not a
deterministic proof.

| Evidence | Establishes | Does not establish |
|----------|-------------|--------------------|
| `scripts/check-opencode-plugin.mjs` (CI job `opencode-host-proof`, strict mode) | The skill is attached (id and expanded body) to a Nix prompt, a control prompt stays clean, MCP is connected, and `/api/skill` lists the skill - with `resume: false`, no credentials and no model call | That the model calls a tool |
| `scripts/check-host-matrix.mjs` (`npm run check:hosts`) | MCP protocol behavior, tool listing, and specific tool calls through the host's own client path (for example Codex app-server) | Any model decision |
| `scripts/check-codex-instructions.mjs` | Codex renders the managed `AGENTS.md` block (global `$CODEX_HOME`) and a project `AGENTS.md` sentinel into its model-visible prompt input, and a never-written control sentinel is absent - offline, with no credentials and no model call | That the model follows the instruction or calls a tool |
| Agent sessions recorded in the host details | That a real agent used the tools once, on the recorded versions | Reproducibility without a model and credentials |

## Installer (`nix-super-skill install`)

The installer writes the skill files and the MCP entry for a host. Hosts are
marked **verified** only when the generated configuration was resolved or
connected by the host itself during the checks below; everything else is
**generated config** (correct for the documented format, but not executed).

| Host | Generated config | Status |
|------|------------------|--------|
| OpenCode | `mcp.servers.nix-super-skill` (`type: local`, `command: [node, <abs cli.js>, mcp]`) in `opencode.json`/`opencode.jsonc`, skill files in `skills/nix-super-skill/`, activation plugin in `plugins/nix-super-skill/`, managed block in `AGENTS.md` | **Verified**: `opencode debug config --standalone` resolved the installed MCP entry with an isolated `HOME`, and `opencode serve` loaded the installed plugin and attached the skill to a Nix prompt (see below) |
| Codex | `[mcp_servers.nix-super-skill]` in `config.toml`, managed block in `AGENTS.md`, skill files in `skills/nix-super-skill/` | **Verified registration and instruction loading**: `codex mcp list --json` with an isolated `CODEX_HOME` returned the server as enabled stdio, and `codex debug prompt-input` rendered the managed `$CODEX_HOME/AGENTS.md` block and a project `AGENTS.md` sentinel into the model-visible prompt input (model behavior not tested) |
| Claude Code | `mcpServers.nix-super-skill` in `.mcp.json` (project) or `~/.claude.json` (global), skill files in `skills/nix-super-skill/`, managed block in `CLAUDE.md`, generated command files in `commands/nix-*.md`, and with `--claude-hook` the `UserPromptSubmit` hook in `settings.json` | **Generated config; MCP connect observed**: with the directory trusted and `MCP_TIMEOUT=180000`, `claude mcp list` and `claude mcp get` reported the stdio server as Connected. The default 30 s health check can still report `Failed to connect - connection timed out` on a saturated machine (module loading is I/O bound; the pre-#184 startup was 36-52 s), and an untrusted directory stays at `Pending approval`. Command files and the hook adapter are covered by deterministic tests, but loading them in the host was not exercised |
| Gemini | `mcpServers.nix-super-skill` (`command`, `args`) in `~/.gemini/config/mcp_config.json` (agy, the current CLI) and `~/.gemini/settings.json` (legacy gemini-cli), or the same pair under `<project>/.gemini` for `--project`; skill files in `skills/nix-super-skill/`; managed block in `GEMINI.md` | **Verified registration**: `agy mcp list` with an isolated `HOME` listed `nix-super-skill` as enabled stdio after `install --host gemini`, and a second install left both files byte-identical. The legacy `@google/gemini-cli` 0.74.1 also listed the `settings.json` entry (`gemini mcp list`; disabled in an untrusted folder). The tool name `mcp_nix-super-skill_nix.eval` is expected from the official docs and was never observed |

The installer never edits a config in a way that drops other settings. JSONC
comments and formatting are preserved in OpenCode configs by editing only the
affected span. Claude Code's `.mcp.json` and `~/.claude.json` must be strict
JSON: a commented file is rejected during pre-flight and left untouched,
because the Claude Code docs state that settings files are strict JSON and do
not document JSONC for these two files. Gemini's `settings.json` and
`config/mcp_config.json` are also strict JSON: `agy` rejects comments in
`mcp_config.json` with a parse error, so a JSONC file is rejected untouched
there too. Malformed configs fail with a clear
message and are left untouched: JSON/JSONC must parse, and TOML is structurally checked (closed table headers, no duplicate
tables, balanced values, no root-level `mcp_servers` key) before and after the
merge. This TOML check is intentionally minimal, not a full TOML parser.
Modified files get a `<file>.bak` backup first, and Codex's
`[mcp_servers.nix-super-skill]` table is updated in place even when its header
has a trailing comment. The OpenCode plugin files are managed copies from the
same package as the CLI, so a re-install refreshes them to the CLI version
(with a backup) even without `--force`; user-editable skill files still need
`--force`. `--no-plugin` skips only the plugin, keeping MCP and the
instruction block, and `--dry-run` writes nothing.

Global paths follow the host environment: OpenCode uses
`$XDG_CONFIG_HOME/opencode` (default `~/.config/opencode`), Claude Code uses
`$CLAUDE_CONFIG_DIR` (default `~/.claude`, including the user
`.claude.json`), and Codex uses `$CODEX_HOME` (default `~/.codex`). An empty
variable is treated as unset. The legacy Gemini CLI uses
`$GEMINI_CLI_HOME/.gemini` when `GEMINI_CLI_HOME` is set and `~/.gemini`
otherwise (upstream `packages/core/src/utils/paths.ts` and
`config/storage.ts`); `agy` 1.6.1 read `~/.gemini` even with
`GEMINI_CLI_HOME` set, as observed with `agy mcp list`. The installer
therefore writes agy's `config/mcp_config.json` under `~/.gemini` and the
legacy `settings.json` under `$GEMINI_CLI_HOME/.gemini` when the variable is
set. The install API also exposes `geminiConfigDir`, the `.gemini`
directory itself, which moves both files (default `~/.gemini`).

The managed instruction block is written to `AGENTS.md` for OpenCode
(`$XDG_CONFIG_HOME/opencode/AGENTS.md` globally, project root with
`--project`) and Codex, to `CLAUDE.md` for Claude Code
(`$CLAUDE_CONFIG_DIR/CLAUDE.md` globally, project root with `--project`), and
to `GEMINI.md` for Gemini (`~/.gemini/GEMINI.md` globally, project root with
`--project`). Markers are host-specific
(`<!-- nix-super-skill:begin:opencode -->`); Codex
keeps the original `<!-- nix-super-skill:begin -->` markers so blocks written
by earlier releases stay managed, and OpenCode/Codex can both own a block in
the same project `AGENTS.md`. Unrelated content is preserved, an existing
block is replaced in place, and incomplete or duplicated markers are rejected
during pre-flight, before any file is written.

## Host details

### Generic MCP stdio client

The reference interoperability check uses the official MCP SDK client against the
built server (`dist/cli.js mcp`) over real stdio. Observed:

- `tools/list` returned 32 tools, including `nix.eval`, `nix.devenv.generate`,
  and `nix.pipeline.list`.
- `nix.eval` with `{ "expression": "1 + 1" }` returned the text `2`.
- `nix.devenv.generate` with `{ "projectDir": <temp>, "language": "rust" }`
  wrote `devenv.yaml`; reading the artifact back showed `version: 1` and a
  `languages` section.
- `nix.pipeline.list` returned 7 pipelines: `ci-pipeline`, `debug-build`,
  `generate-module`, `migrate-shell`, `new-project`, `optimize-closure`,
  `update-flake`.

This validates the server side of MCP. It does not prove that every host exposes
the same tools or follows the same lifecycle.

### OpenCode

Version: OpenCode v2.4.3.

- **Discovery: validated.** In a project with an `opencode.json` MCP entry,
  `opencode debug config` resolved the server, including its command array.
- **Instructions: skill expanded when attached; AGENTS.md not exercised.**
  OpenCode V2 discovers skills only from `skills/<id>/SKILL.md` (global
  `~/.config/opencode/skills`, project `.opencode/skills`, plus the
  `.claude/skills` and `.agents/skills` compatibility paths). The package
  ships `.opencode/skills/nix-super-skill/SKILL.md` with `name` and
  `description` frontmatter, next to the legacy
  `.opencode/skill/nix-super-skill/skill.yaml` and `USAGE.md` used by other
  hosts. A probe confirmed that `skills/<id>/SKILL.md` is discovered while
  `skills/<id>/skill.yaml` and the singular `skill/<id>/skill.yaml` are not.
  The plugin attach check above shows the host expands an attached skill id
  into the full `<skill_content>` text. The installer's `AGENTS.md` block was
  not exercised. `GET /api/skill` lists a skill only after it is registered
  (the plugin registers `nix-super-skill` at the first prompt admission); an
  earlier probe with a `SKILL.md` but no registration returned an empty list,
  and the proof now asserts the skill appears after the Nix prompt.
- **MCP and tools: validated by an agent session and by the proof.** A real
  agent executed MCP tools from this server; the proof does not repeat that
  because it needs a model. The proof does poll `GET /api/mcp` until the host
  reports `nix-super-skill` as `connected`, which it did after the lazily
  started MCP server finished its handshake. An earlier empty `GET /api/mcp`
  was observed before that connection completed, so treat the endpoint as
  authoritative only after polling to a terminal status.
- **Hooks / slash commands: plugin load and prompt hook validated.**
  OpenCode hooks are declared in `skill.yaml`, but they were not exercised
  through the host. The V2 activation plugin (`nix-super-skill install` copies
  it to `plugins/nix-super-skill/`) was loaded by a real `opencode serve` in an
  isolated `HOME`, and its `prompt` hook attached the skill to a Nix prompt:
  the enqueued message (`resume: false`, so no model call) carried the expanded
  `<skill_content name="nix-super-skill">` text. Plugin discovery was probed
  empirically on v2.4.3: both `plugin/` and `plugins/` are scanned, direct
  `.js`/`.ts` files and immediate directories load, a directory without
  `package.json` loads `index.js`, and a directory with `package.json`
  `exports` loads the matching export (`main` alone is not used). `GET
  /api/plugin` returned an empty list even for a loaded plugin, so the server
  log (`loading plugin`) is the reliable marker. The `tool.execute.before`
  callback did not fire for a successfully executed `session.shell` API call
  (`echo hook-probe`, exit 0), so tool-hook invocation remains unverified
  without a model-driven tool call, as does directive injection into the model
  context. The `/nix` command was not exercised. The deterministic proof
  below covers the plugin load, the expanded skill body, the control prompt,
  the MCP connection and the skill listing.

`opencode mcp list` is not authoritative for discovery. With the same project
configuration that `debug config` resolved, it has shown different results across
runs and modes:

- `✓ nix-super-skill connected` from the background service;
- `No MCP servers configured` on a first run and with `--standalone`;
- `pending` and `failed: Request timed out` in other runs.

Use `opencode debug config` before concluding that MCP is unavailable.

**Deterministic activation proof.** `scripts/check-opencode-plugin.mjs`
(also run by `npm run check:hosts` and by
`tests/integration/opencode-plugin-host.integration.test.ts`) installs the
built skill into an isolated `HOME` with its own XDG directories, starts
`opencode serve` on an ephemeral loopback port, and asserts, without an LLM
call or credentials:

- the installer wrote the skill and the activation plugin under
  `$XDG_CONFIG_HOME/opencode`, and nothing under `HOME/.config/opencode`;
- the host log shows the plugin loading from the installed
  `plugins/nix-super-skill` directory;
- a Nix prompt enqueued with `resume: false` has `nix-super-skill` in
  `payload.skills` **and** the expanded body (a marker line taken from the
  installed `SKILL.md`, so an id alone fails);
- a control prompt ("write me a haiku about penguins"), also
  `resume: false`, has no `nix-super-skill` entry;
- `GET /api/mcp` reports the server `connected` (polled with a bounded
  timeout, because the MCP server connects lazily after the HTTP server);
- `GET /api/skill` lists `nix-super-skill`.

The proof raises only the host's MCP startup budget in the throwaway project
config; it does not change the installer, the plugin or the MCP server.

Locally it skips (not fails) when the `opencode` CLI or `dist/cli.js` is
missing. Strict mode (`--strict`, alias `--require-build`) turns both into
failures; the CI job uses it because it builds the project and installs the CLI
first, so a skip there would be a silent pass. `npm run check:hosts` runs the
proof in non-strict mode on purpose, matching its other host checks, which skip
host CLIs that are not installed.

The proof is bounded. Worst case for one run is about 12 minutes: install 2,
server start 2, Nix prompt retry 2, control prompt 1, MCP connection 3, skill
list 1, teardown. The CI job sets `timeout-minutes: 25`, which also covers
checkout, `npm ci`, the build and the CLI install, so a hung run fails instead
of consuming the default limit. CI pins the OpenCode CLI exactly to
`@opencode/cli@2.4.3`, the version verified here.

### Codex

Version: codex-cli 0.167.2.

- **Discovery: validated.** With an isolated `CODEX_HOME`,
  `codex mcp add nix-super-skill -- node <path>/dist/cli.js mcp` wrote
  `config.toml`, and `codex mcp list --json` returned the server with
  `enabled: true` and a `stdio` transport.
- **Instructions: validated for loading; model behavior not tested.** The
  installer writes a managed `AGENTS.md` block, and the deterministic proof
  below observes it in Codex's model-visible prompt input.
- **MCP: validated.** The deterministic check drives `codex app-server` over
  stdio JSON-RPC with an isolated `CODEX_HOME`. After `initialize`,
  `initialized`, and `thread/start`, `mcpServerStatus/list` reported
  `runtimeStatus: connected` for `nix-super-skill`, with 32 tools and the
  server's advertised metadata. The app-server protocol is a Codex CLI
  interface, not a stable public API.
- **Tools: validated.** Over the same app-server connection,
  `mcpServer/tool/call` for `nix.pipeline.list` returned the 7 pipelines, and
  `nix.eval` with `{ "expression": "1 + 1" }` returned the text `2`.
- **Hooks / slash commands: N/A.** No Codex-specific hooks or slash commands are
  shipped.

**Deterministic instruction proof.** `scripts/check-codex-instructions.mjs`
(also run by `npm run check:hosts`) installs the built skill with
`nix-super-skill install --host codex` (global scope) into an isolated `HOME`
and `CODEX_HOME`, so the real `~/.codex` is never touched, writes a
project-level `AGENTS.md` containing a sentinel, and runs
`codex debug prompt-input hello`, which renders the model-visible prompt input
list as JSON offline, without credentials and without a model call. It asserts
that:

- the managed block text (`call a Nix tool before running the nix CLI`) is in
  the rendered input;
- the project-level sentinel is also in the rendered input, which shows Codex
  loads `AGENTS.md` hierarchically;
- a control sentinel that was never written is absent.

The proof establishes **instruction loading only**: Codex feeds the block to
the model. It does not prove that the model follows the instruction or calls a
tool - that needs a model turn. It is bounded (install 120 s, prompt render
60 s) and skips (not fails) when the `codex` CLI or `dist/cli.js` is missing;
`--strict` (alias `--require-build`) turns both into failures for CI.

### Claude Code

Version: Claude Code 2.1.337.

- **Discovery: validated.** `claude mcp add --scope project nix-super-skill
  -- node <path>/dist/cli.js mcp` wrote the server to the project `.mcp.json`;
  `claude mcp get nix-super-skill` reported `Scope: Project config`. The
  deterministic proof below also installs at user scope and reads that
  registration back from an isolated `.claude.json`.
- **Instructions: not tested.** The installer writes a managed
  `CLAUDE.md` block and one command file per catalog entry to
  `<config>/commands/nix-*.md` (for example `/nix-eval`), but loading either
  in Claude Code was not verified: it needs a trusted directory and a model
  turn.
- **MCP: validated connection with seeded trust and a raised timeout.**
  With an isolated `HOME`/`CLAUDE_CONFIG_DIR` and the host's own trust state
  seeded in `~/.claude.json` (`projects.<path>.hasTrustDialogAccepted: true`,
  `enabledMcpjsonServers: ["nix-super-skill"]`), Claude Code starts the
  registered stdio server, and `claude mcp get nix-super-skill` reports
  `Status: Connected` when `MCP_TIMEOUT=180000` is set. Startup measured
  36-52 s on the loaded validation host against the 30 s default before #184;
  since then the server answers `initialize` before building the skill
  context (2.3 s median on a load-13 host), so only module loading remains on
  that path. Without trust the server stays at `⏸ Pending approval (run claude to
  approve)` or `Not checked (folder not trusted)` and is not health-checked;
  approval happens through the interactive workspace trust dialog, and this
  CLI version documents no non-interactive command or flag that grants trust.
  The check pre-seeds that trust state in an isolated config (never the real
  one); it does not bypass the permission prompt in any real configuration.
  Tool listing and calls still need a model turn and were not exercised.
- **Tools: not tested.** Agent runs were blocked by provider model errors.
- **Hooks / slash commands: generated and adapter-verified; host invocation not tested.**
  `install --host claude` writes command files and, with `--claude-hook`, merges a
  `UserPromptSubmit` hook into `settings.json`. The adapter (`nix-super-skill
  claude-hook`) reads the documented stdin payload and prints
  `{"hookSpecificOutput":{"hookEventName":"UserPromptSubmit","additionalContext":"..."}}`
  only for Nix-related prompts (or when forced). Claude Code actually invoking the
  registered hook was not exercised, because that needs a trusted directory and a
  model turn.

Verified-vs-expected for the Claude Code layers:

| Layer | Status | Evidence |
|-------|--------|----------|
| MCP connection | **Validated (host started the server)** | The deterministic proof installs at user scope in an isolated config, pre-seeds directory trust, raises `MCP_TIMEOUT` and observes `claude mcp get`/`claude mcp list` spawn the stdio server and report `Connected` (startup 36-52 s on the loaded validation host against the 30 s default before #184; the handshake no longer waits for the skill context). No tool was listed or called. |
| Slash command files | **Generated and format-checked** | 15 files under `<config>/commands/`; tests assert YAML frontmatter (`description`, `argument-hint`, the `mcp__nix-super-skill__nix*` allowed-tools glob for read-only tools), `$ARGUMENTS`, the canonical tool name, and both possible callable spellings. The host loading them was not executed. |
| Hook registration | **Generated and merge-verified** | `settings.json` keeps pre-existing hooks and settings, stays valid JSON, and a second install is a no-op. |
| Hook adapter | **Verified against the documented contract** | Realistic payloads from the docs produce the expected `additionalContext`; empty or invalid stdin exits 0 with no output. The host invoking it was not executed. |

**Deterministic host proof.** `scripts/check-claude-host.mjs` (also run by
`npm run check:hosts`) installs the built skill with
`nix-super-skill install --host claude` (global scope) into an isolated `HOME`
and `CLAUDE_CONFIG_DIR`, so the real `~/.claude` and `~/.claude.json` are
never touched. It pre-seeds `projects.<cwd>.hasTrustDialogAccepted = true` in
the isolated `.claude.json` (the key the interactive trust dialog sets; the
check prints that it did this - no user clicked anything and no prompt is
bypassed), temporarily points the registered command at a recording shim that
execs the real server, and runs `claude mcp get nix-super-skill` and
`claude mcp list` with `MCP_TIMEOUT=180000` (the proof keeps a raised budget:
the default 30 s can still be too short on a saturated host while the MCP SDK
modules load, see #184).

It asserts that the registration exists and points at the built CLI, that the
host actually executed it (the shim's recorded command line is reported), and
that the status is neither `Pending approval` nor `Not checked`;
`✔ Connected` is PASS. What it establishes: the host reads the registration,
spawns our stdio server and completes the MCP initialize handshake. What it
does not establish: that the model calls a tool, that the slash command files
are loaded, that the `UserPromptSubmit` hook is invoked, or that `CLAUDE.md`
instructions are loaded - those need a model turn or a live session.

It reports three distinct outcomes: PASS when Connected, TIMEOUT when the host
spawned the server but the health check timed out (including the measured time
and a reference to #184; the host matrix does not count this as a failure), and
FAIL when the server was not started at all (`Pending approval` /
`Not checked`) or a prerequisite is missing in `--strict` mode. The standalone
script exits 2 on TIMEOUT. Locally it skips (not fails) when the `claude` CLI
or `dist/cli.js` is missing; the CI job `claude-host-proof` installs Claude
Code 2.1.337, builds, and runs it with `--strict` inside a 20-minute job
timeout, with no credentials and no model call.

Activation path for Claude Code: the managed `CLAUDE.md` block (always
loaded when the host loads instructions), the opt-in `UserPromptSubmit` hook
(detects Nix intent with `detectNixIntent` and injects the protocol), and the
manual `/nix-*` commands (one per catalog entry). None of the three was
observed inside a live Claude Code session.

MCP tool naming is only partly verified. The documented full name is
`mcp__<server>__<tool>`, so the server prefix is certain, but the official
permissions reference only says that characters such as `.` become `_` in MCP
names (<https://code.claude.com/docs/en/permissions>) without pinning whether a
plain server's tool segment keeps the dot in `nix.eval`. Because listing
tools needs a model turn, the dot-vs-underscore form is **UNVERIFIED**.
The implementation therefore does not assert one spelling: command
`allowed-tools` uses the `mcp__nix-super-skill__nix*` glob (allow-rule globs
after a literal `mcp__<server>__` prefix are documented), the prose names the
canonical `nix.eval` tool, and the agent is told to use the exact callable name
shown by `/mcp`.

The hook contract was verified against the official reference
(<https://code.claude.com/docs/en/hooks>): stdin is one JSON object with
`session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`
and `prompt`; on exit 0, plain stdout or
`hookSpecificOutput.additionalContext` is added as context. The adapter never
executes the prompt.

### Gemini

`agy` 1.6.1 (Google Antigravity) is the current Gemini agent CLI; the legacy
`@google/gemini-cli` 0.74.1 is still published and both share `~/.gemini`.
Only MCP registration discovery was executed; what the repository ships beyond
that is **generated configuration** based on the official documentation:

- **Discovery: validated for MCP registration.** `agy mcp list` needs no
  OAuth. With an isolated `HOME` it printed `No MCP servers configured.`
  before the install and listed
  `nix-super-skill  stdio  enabled  <node> <cli.js> mcp` after
  `nix-super-skill install --host gemini`. A second install reported every
  file `unchanged` and left `config/mcp_config.json` and `settings.json`
  byte-identical. `agy mcp add <name> <command> ...` writes
  `~/.gemini/config/mcp_config.json` as
  `{ "mcpServers": { "<name>": { "command": "...", "args": [...],
  "disabled": false } } }`; the installer omits `disabled` because agy lists
  an entry without it as enabled (verified), and it preserves other servers
  and their fields. With `GEMINI_CLI_HOME` set, agy's file stays at
  `$HOME/.gemini/config/mcp_config.json` while the legacy `settings.json`
  goes to `$GEMINI_CLI_HOME/.gemini/settings.json`, because agy ignores the
  variable. Skill files and `GEMINI.md` follow the same split: they are
  copied to the legacy root - `$GEMINI_CLI_HOME/.gemini/skills/nix-super-skill/`
  and `$GEMINI_CLI_HOME/.gemini/GEMINI.md` when the variable is set,
  `~/.gemini/...` otherwise - or to `<project>/.gemini/` with `--project`.
  agy's skill discovery and `GEMINI.md` loading are unverified, so with
  `GEMINI_CLI_HOME` set those shared files may not be where agy looks: it
  ignores the variable for MCP, and its behavior for skills is unknown.
- **Project scope: not observed.** `agy mcp add` run from a project
  directory still wrote the user-level config, and `agy mcp list` from a
  project containing `.gemini/config/mcp_config.json` did not list that
  server. The installer still writes both project-scope files (the legacy
  CLI documents project `settings.json`), but neither CLI was observed to
  read the project `config/mcp_config.json`: agy ignores project scope and
  the legacy CLI reads only `settings.json`. agy's MCP config appears to be
  user-level only.
- **`settings.json`: legacy CLI only.** Our installer previously wrote only
  `mcpServers` in `settings.json`, which `agy mcp list` does not see. The
  legacy `@google/gemini-cli` 0.74.1, installed in an isolated prefix, did
  list entries from `settings.json` with `gemini mcp list` (shown disabled
  because the folder was untrusted). The installer now writes the same entry
  to both files.
- **Strict JSON.** `agy mcp list` fails to parse a `mcp_config.json` with
  comments (`invalid character '/' looking for beginning of object key
  string`), so both Gemini files are treated as strict JSON: a JSONC file is
  rejected during pre-flight and left untouched.
- **Instructions: generated, not tested.** A managed
  `<!-- nix-super-skill:begin:gemini -->` block is written to
  `~/.gemini/GEMINI.md` (global) or `<project>/GEMINI.md` (project). Gemini's
  skill discovery injects only the skill name and description into the system
  prompt; the **model** decides to call `activate_skill`, the user confirms,
  and only then is the SKILL.md body injected. Activation is therefore
  model-decided, unlike the OpenCode plugin's prompt hook, and nothing here
  proves the model will choose it.
- **MCP connection: not tested.** `agy mcp list` proves that the registration
  is discovered, not that agy starts the server or exposes its tools; that
  needs an authenticated session and a model turn, which were not run.
  Gemini's documented MCP tool naming is
  `mcp_<serverName>_<toolName>`, with characters outside `[A-Za-z0-9_\-.:]`
  replaced by `_`. This server's tools are therefore expected as
  `mcp_nix-super-skill_nix.eval`: the dot in `nix.eval` is allowed, and the
  server name `nix-super-skill` is untouched because hyphens are allowed.
  Gemini's docs warn against underscores in server names because their tool
  name parser splits the FQN on the first underscore after `mcp_`; that is
  Gemini's rule, quoted from its documentation. Our own policy script
  (`scripts/skill-manifest-policy.mjs`) does not parse FQNs at all: it strips
  the hardcoded prefix `mcp_nix-super-skill_` from an example and matches the
  remainder against the tool inventory. This is expected from the
  documentation, never verified:
  <https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md>.
- **Tools: not tested.** No Gemini tool listing or invocation was executed,
  and `~/.gemini/skills/` / `GEMINI.md` loading was not exercised either:
  both need an authenticated session.
- **Hooks / slash commands: N/A.** No Gemini-specific hook or slash command is
  shipped.

The packaged `SKILL.md` follows the Agent Skills layout Gemini documents (a
directory containing `SKILL.md`, with `name` and `description` frontmatter;
the name matches its directory and is lowercase with hyphens):
<https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/skills.md>.

Do not claim Gemini MCP connection, tool execution, skill discovery or
`GEMINI.md` loading support without an authenticated run; `agy mcp list`
only proves MCP registration discovery.

## Repeatable check

`scripts/check-host-matrix.mjs` (run with `npm run check:hosts`) is a
**development-only** check: it lives under `scripts/`, which is deliberately not
part of the published npm package (`files` in `package.json` ships only `dist/`,
the skill files, README and LICENSE). Run it from a checkout after
`npm ci && npm run build`; it is not available from an installed package. It
performs the deterministic, no-LLM checks:

- starts the built MCP server over stdio with the official SDK client and checks
  `tools/list`, `nix.eval` (when Nix is available), the generated `devenv.yaml`
  and `devenv.nix` artifacts, and the 7 pipelines;
- resolves an OpenCode project MCP entry with `opencode debug config` and records
  the `opencode mcp list` status as information only;
- runs the OpenCode activation proof (isolated `HOME`, installed plugin, Nix
  prompt with id and expanded body, control prompt without the skill,
  `GET /api/mcp` connection, `GET /api/skill` listing) in non-strict mode, so
  a missing host CLI or build is skipped rather than failed. The
  `opencode-host-proof` CI job runs the standalone script in strict mode
  instead (`--strict`), with no credentials and no model call;
- registers and discovers a Codex stdio server in an isolated `CODEX_HOME`,
  then drives `codex app-server` JSON-RPC to connect to it, verify the tool
  list, and call `nix.pipeline.list` and (when Nix is available) `nix.eval`;
- runs the Codex instruction-loading proof (isolated `HOME`/`CODEX_HOME`,
  managed block and project sentinel present in `codex debug prompt-input`,
  never-written control sentinel absent) in non-strict mode, so a missing host
  CLI or build is skipped rather than failed;
- runs the Claude Code host proof (isolated `HOME` and
  `CLAUDE_CONFIG_DIR`, pre-seeded directory trust, raised `MCP_TIMEOUT`,
  recorded host spawn, `claude mcp get`/`mcp list`) in non-strict mode, so a
  missing host CLI or build is skipped rather than failed and a health-check
  timeout is reported as TIMEOUT instead of a failure;
- runs the Gemini registration proof when `agy` is on PATH (isolated
  `HOME`, `install --host gemini`, `agy mcp list` must list
  `nix-super-skill` as enabled, second install byte-identical) and skips it
  when `agy` is absent; Gemini is never reported as PASS without that real
  proof;
- never calls an LLM.

```bash
ONNXRUNTIME_NODE_INSTALL=skip npm ci
npm run build
npm run check:hosts
```

On the machine used for this change the summary was `35 passed, 0 failed, 0 skipped` (agy present, legacy gemini CLI absent), including the 10 OpenCode proof checks, the Claude Code host proof, the Gemini registration proof, the Codex MCP check and the Codex instruction-loading proof. The script exits non-zero only when an executed deterministic check fails; a TIMEOUT is listed separately in the summary when it happens.

## MCP startup time and launcher

MCP startup is bounded by the launcher, not by the server: a cold
`npx -y nix-super-skill mcp` resolution measured 72 s on one machine (3.5 s
warm), which exceeds a 60 s client request timeout (#189). The installer avoids
this by registering `node <absolute cli.js> mcp`; manual `npx` entries should
pin a version or use a global install.

Since #184 the server answers `initialize` before it builds the skill context
(knowledge stores, pipelines, 32 tools), so the handshake only waits for the
process, the cheap logging setup and the MCP SDK module graph. Measured on the loaded development host
(4 cores, 5 runs of alternating builds): median 5.6 s before and 2.3 s
after under load ~13, 2.5 s and 1.0 s in a later session as the load varied;
the within-session spread is up to ~1.3 s. What remains is module loading,
which is I/O bound and cannot be removed without replacing the server
implementation. The first `tools/list` or `tools/call` pays the deferred
skill build (median 6.3 s on the same host). `npm run bench:mcp-startup`
reproduces both numbers (`--tools` adds the second). See the README section "MCP startup, timeouts, and npx caches" for
cache cleanup and the `nix.eval timeoutMs` parameter.

## Not claimed

- Universal native support in any host.
- That any host forces the model to call a tool: attachment and instructions
  are the limit (see Deterministic vs model-decided).
- That Codex follows the managed `AGENTS.md` instruction or calls a tool
  because of it: the block is proven loaded into the prompt input, but model
  behavior is not.
- Claude Code model tool calls, `CLAUDE.md` loading, command-file loading,
  or the registered hook actually being invoked by the host. The MCP connection
  itself is covered by the deterministic proof (host spawn plus `✔ Connected`
  with pre-seeded trust and a raised timeout in an isolated config, see above).
- Gemini MCP connection, tools, hooks, skill activation, skill discovery, or
  `GEMINI.md` loading. MCP registration discovery is covered by
  `agy mcp list`; everything past that needs an authenticated session.
- OpenCode `AGENTS.md` loading, model-context directive injection, tool-hook
  execution, or the `/nix` slash command. What was validated is the plugin
  loading from the installed `plugins/nix-super-skill/` directory and the
  prompt hook attaching the skill (with `resume: false`, no model call).
