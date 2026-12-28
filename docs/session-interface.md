# The session of a command — one answer for every IDE and every channel

Implemented under `SRQ-AIA-012` in `src/agent-session.ts` and consumed across Cmoniq CLIs and MCP
servers (including `rattorney`'s automatic `program` derivation under `SRQ-RAT-139` and
`rizzstructions`'s standalone `focus_work` MCP server).

## Why

A tool's CLI and stdio MCP server run outside IDE hook payloads. Without one shared resolver,
CLI/MCP calls previously fell back to `opencode` whenever `RATTORNEY_PROGRAM` was unset, writing
contract state under `opencode` while hooks read `claude-code`, `antigravity`, or `codex`.

## The interface

```ts
resolveCommandSession(options?: ResolveCommandSessionOptions) -> CommandSessionResolution
detectAgenticIde(env?, options?) -> AgenticIde | undefined
agentSessionOf(env?) -> string
isAgentEnvironment(env?) -> boolean
formatUnknownSessionInstruction(commandHint?) -> string
```

Every Cmoniq CLI and MCP server asks `ide-adapter` for the command's session and agentic IDE rather
than re-implementing IDE environment checks. The resolution order is identical for shell commands
and MCP calls.

## Environment variables & IDE signals

| Signal kind | Variables / sources checked (in priority order) |
|---|---|
| Explicit IDE override (`EXPLICIT_IDE_VARIABLES`) | `RATTORNEY_PROGRAM`, `CMONIQ_IDE` (`opencode`, `claude-code`, `antigravity`, `codex`) |
| Session ID (`AGENT_SESSION_VARIABLES`) | `RATTORNEY_SESSION_ID`, `OPENCODE_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, `ANTIGRAVITY_CONVERSATION_ID`, `CODEX_THREAD_ID` |
| Agent presence mark (`AGENT_MARK_VARIABLES`) | `CLAUDECODE`, `ANTIGRAVITY_AGENT` |
| Process ancestry fallback | `resolveIdePid(ide)` when `probeProcessTree` is enabled and no IDE env var is set |

## How each IDE supplies the session

| IDE | Session & IDE hand-off |
|---|---|
| **OpenCode** | Sets `OPENCODE_SESSION_ID` in command environments (`ide-adapter` maps it to `opencode`). |
| **Claude Code** | `ide-adapter` writes `RATTORNEY_SESSION_ID` and `RATTORNEY_PROGRAM=claude-code` into `CLAUDE_ENV_FILE` (`src/programs/claude-code-session-env.ts`), the warm hook daemon forwards `RATTORNEY_SESSION_ID`, `RATTORNEY_PROGRAM`, and `CMONIQ_IDE`, and Claude Code sets `CLAUDE_CODE_SESSION_ID` / `CLAUDECODE`. |
| **Antigravity** | Recognizes `ANTIGRAVITY_CONVERSATION_ID` and `ANTIGRAVITY_AGENT`, process ancestry, and `session/<slug>` worktree branches on shell commands; shared global MCP servers still receive the conversation ID via explicit `session`. |
| **Codex** | Sets `CODEX_THREAD_ID` (`ide-adapter` maps it to `codex`). |

## Resolution order (`resolveCommandSession`)

1. **Explicit session argument** (`explicitSession` from `--session` or MCP `session`) -> `source: "explicit"`.
2. **Environment variables** (`AGENT_SESSION_VARIABLES` via `agentSessionOf(env)`) -> `source: "env"`.
3. **Session-owned worktree branch** (`session/<slug>` in `cwd`; shared branches such as `main` never guess a session) -> `source: "worktree"`.
4. **Refusal with guidance:** returns `{ ok: false, agenticIde?, instruction }` produced by `formatUnknownSessionInstruction(commandHint)`, telling the caller to name the session explicitly (e.g. `--session <session-id>` or `session: "<session-id>"`).

**Headless and non-IDE invocations:** when a command supplies a session id outside any agentic IDE
(for example `taskybara` setting `RATTORNEY_SESSION_ID` or a plain terminal passing `--session`)
and process ancestry finds no IDE, `resolveCommandSession` returns `{ ok: true, sessionId, source }`
with `agenticIde` omitted.

**Limit:** a single long-lived global MCP server shared across multiple conversations (such as
Antigravity Desktop's global `rattorney mcp`) runs outside session worktrees and learns the
conversation ID only from the explicit `session` parameter on each call.
