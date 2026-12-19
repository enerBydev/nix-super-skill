# MCP protocol conformance

Behavior of `nix-super-skill mcp` (stdio) and the `GenericMCPServer`,
`ClaudeCodeMCPServer` and `CodexMCPServer` integrations. The conformance layer
lives in `src/integrations/mcp-conformance.ts` and wraps every transport the SDK
`Server` connects through.

## Lifecycle

The MCP lifecycle requires `initialize` to be the first interaction. The server
enforces it:

- A request before `initialize` is answered with `-32002` (server not
  initialized) and `data: { code: "SERVER_NOT_INITIALIZED", method }`. `-32002`
  is the implementation-defined "server not initialized" code used by MCP
  implementations (the JSON-RPC `-32000..-32099` range is reserved for exactly
  this).
- `ping` is allowed before `initialize`, as the lifecycle specification permits.
- A second `initialize` on the same connection is answered with `-32600` and
  `data: { code: "ALREADY_INITIALIZED" }`. It does not renegotiate the protocol
  version, so a client cannot downgrade an established session.
- `notifications/initialized` before the handshake is ignored (notifications
  never get a response). After the handshake it is passed to the SDK.

## Startup

`nix-super-skill mcp` starts the stdio transport and answers `initialize`
before it builds the skill context (knowledge stores, pipeline definitions
and the 32 tools). The context is built on the first `tools/list` or
`tools/call` (`AgentProtocol.ensureTools`, backed by
`src/integrations/opencode/lazy-skill.ts`), once per process:

- a host health check completes without waiting for the stores or pipelines;
- logging and tracing are initialized eagerly (cheap, ~30 ms) so startup
  warnings still reach stderr for a session that only performs the handshake;
- a broken data directory surfaces as a `-32603` error on the first tool
  request instead of preventing the handshake; configuration is still read
  eagerly for logging, so an unreadable config file fails at startup;
- `resources/*` and `prompts/*` never build it, because their catalog is
  registered eagerly and only tools need the context;
- shutdown closes the stores only if the context was actually built, and
  repeated SIGINT/SIGTERM run that one shutdown and still exit with its code
  (a rapid double SIGTERM exits 0 instead of killing the process).

The OpenCode plugin path (`createOpenCodeSkill`) keeps eager initialization.
`npm run bench:mcp-startup` measures the time to the `initialize` response.

## Error codes

| Code | When |
|------|------|
| `-32700` | The frame is not valid JSON. |
| `-32600` | Valid JSON but not a valid MCP/JSON-RPC message: batch arrays, wrong member types, a null request id, or a repeated `initialize`. |
| `-32601` | Unknown method. |
| `-32602` | Invalid request params (`tools/call` without `params.name`, malformed `initialize`, ...) or tool arguments that violate the tool's JSON Schema. |
| `-32603` | Unexpected failure inside a handler (for example a tool that throws). |
| `-32002` | A request arrived before `initialize`. |

`-32602` responses carry bounded structured data:

```json
{
  "code": "INVALID_ARGUMENTS",
  "reason": "SCHEMA",
  "tool": "nix.eval",
  "issues": [{ "path": "/expression", "keyword": "type", "message": "must be string" }],
  "issueCount": 1,
  "truncated": false
}
```

At most 10 issues are included, each path/keyword/message is capped at 200
characters (with an explicit `[truncated N chars]` marker), and the error
message is capped at 1024 characters. Raw zod/AJV dumps are never forwarded.

Request-param errors use `data: { code: "INVALID_PARAMS", method, issues,
issueCount, truncated }`.

## Tool argument errors

- Schema violations are protocol errors (`-32602`), whether they come from the
  request shape or from the tool's `inputSchema`.
- Argument payloads above the 4 MiB bound stay tool errors (`isError: true`
  with a text message), preserving the #127/#138 contract that a huge payload
  is reported to the caller without closing the connection.

## Server metadata

`initialize` returns `serverInfo: { name: "nix-super-skill", version }`, where
`version` is read from `package.json` at runtime (`src/core/version.ts`), plus
`instructions` telling the host to call a Nix tool before the nix CLI for Nix
work, describing the `nix.*` tool naming (hosts may prefix it with the server
name) and the error contract. The same version feeds the health check and the
wiki updater `User-Agent`.

## Prompts and resources

The server advertises the `prompts` and `resources` capabilities and
registers a fixed catalog at startup (`src/integrations/mcp-catalog.ts`), so
every advertised entry can really be served:

| Kind | Name / URI | Arguments | Content |
|------|------------|-----------|---------|
| Prompt | `nix-workflow` | `task` (required) | Tool-first protocol plus the task; points at the USAGE.md resource before mutating operations. |
| Prompt | `nix-knowledge` | `question` (required) | Template for `nix.knowledge.query` with citation and mode/`degradedReason` guidance. |
| Resource | `skill://nix-super-skill/SKILL.md` | - | Packaged SKILL.md (`text/markdown`, read-only). |
| Resource | `skill://nix-super-skill/USAGE.md` | - | Packaged USAGE.md (`text/markdown`, read-only). |

Prompt semantics:

- `prompts/list` returns each prompt's name, description and declared
  arguments (`name`, `description`, `required`).
- `prompts/get` substitutes `{{argument}}` placeholders and returns one
  `user` text message. A required argument that is absent is rejected with
  `Missing prompt argument: <name>`; an unknown prompt with
  `Prompt not found: <name>`.
- The catalog is registered by every stdio MCP integration (generic, Claude
  Code, Codex), not only by the CLI's `mcp` command.

Resource semantics:

- Resources are listed with metadata (`uri`, `name`, `description`,
  `mimeType`) and read lazily through `resources/read`, so a host always gets
  the file as it is at read time.
- Paths are resolved relative to the compiled module
  (`dist/integrations/mcp-catalog.js` -> package root), so both an installed
  package and a repository checkout serve the same packaged files.
- An unknown URI is rejected with `Resource not found: <uri>`; a missing
  packaged file with `Resource file not found: <uri> (expected at <path>)`;
  a resource with no text content with `Resource has no text content: <uri>`.
- Resources are read-only: MCP exposes no write path for them. The REST API
  keeps its own separate registry, so its `/prompts` and `/resources`
  endpoints stay empty unless something registers on that instance.

How hosts invoke them:

- OpenCode exposes each MCP prompt as a slash command named
  `<server>:<prompt>`, for example `/nix-super-skill:nix-workflow <task>`
  (verified through `GET /api/command` against OpenCode v2.4.3). OpenCode
  splits the text like shell words, so quote a multi-word argument:
  `/nix-super-skill:nix-workflow "build the dev shell"`.
- Claude Code is expected to name them `/mcp__<server>__<prompt>`; this is
  not verified here because the directory must be trusted before the server is
  health-checked.
- Any other MCP client that supports prompts or resources shows them in its
  own UI; the server side is the same `prompts/list`, `prompts/get`,
  `resources/list` and `resources/read` requests.

## Logging

stdout is reserved for JSON-RPC; every log line goes to stderr. When pretty
printing is requested (`logging.prettyPrint` /
`NIX_SUPER_SKILL_LOG_PRETTY=true`) the server uses `pino-pretty` only if it can
be resolved. It is not a dependency, so otherwise the server logs JSON to
stderr, writes a one-line notice, and starts normally.

## Upstream (MCP TypeScript SDK) limitations

These are behaviors of `@modelcontextprotocol/sdk` that the conformance layer
works around or documents:

- **No lifecycle enforcement.** `Protocol`/`Server` answer `tools/list` before
  `initialize`, and `_oninitialize` overwrites the client version and
  capabilities on every call, so a second `initialize` silently renegotiates.
  We enforce the lifecycle in `McpConformanceTransport`.
- **Raw validation errors.** `Server.setRequestHandler` wraps `tools/call` and
  throws `McpError(-32602)` whose message is the raw zod issue dump (the code
  is right, the payload is not). Because the wrapper owns that path, we route
  `tools/call` through `fallbackRequestHandler` and validate with
  `CallToolRequestSchema` ourselves, returning bounded structured data.
- **Frame validation is transport-level.** `StdioServerTransport` closes the
  connection when a message fails to parse or exceeds its buffer. Our
  `ResilientStdioServerTransport` replaces it and answers `-32700`/`-32600`
  without closing. Other transports (for example `InMemoryTransport`) receive
  already-parsed objects, so frame-level `-32700`/`-32600` handling only exists
  on the stdio path.
- **Batching.** JSON-RPC 2.0 allows batches; MCP does not. A batch array is
  rejected as `-32600`.
- **Null request ids.** JSON-RPC 2.0 allows `id: null` on requests (not
  recommended); MCP's `RequestId` is `string | number`, so a null id is
  rejected with `-32600` and a null id in the response.
- **Unsolicited responses.** A JSON-RPC *response* sent to the server is a
  valid message with no pending request; the SDK accepts and ignores it. There
  is no error defined for it, in the SDK or in JSON-RPC.
- **Cancellation.** `notifications/cancelled` is forwarded to the SDK, but the
  server does not abort a tool that is already executing; it only prevents a
  response from being sent for the cancelled request.
