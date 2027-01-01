<!-- generated: public-kit.readme-header -->
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/lockup-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/lockup-light.svg" />
    <img src="./assets/lockup-light.svg" alt="ide-adapter by Cmoniq — Unified hook events, actions, and settings adapter for agentic IDEs" width="760" height="110" />
  </picture>
</p>

<p align="center"><strong>One hook interface across OpenCode, Claude Code, Codex, and Antigravity — unsupported actions are never faked.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@cmoniq/cmoniq-ide-adapter"><img src="https://img.shields.io/npm/v/%40cmoniq%2Fcmoniq-ide-adapter?style=flat-square&amp;color=0EB39C&amp;label=npm" alt="npm version" /></a>
  &nbsp;
  <a href="https://github.com/cmoniq/cmoniq-ide-adapter/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/cmoniq/cmoniq-ide-adapter/ci.yml?branch=main&amp;style=flat-square&amp;label=CI" alt="CI status" /></a>
</p>

<p align="center">
  <a href="llms.txt"><strong><code>llms.txt</code> (For Agents)</strong></a>
</p>
<!-- /generated -->

---

`ide-adapter` translates IDE-specific hook payloads into one canonical event model and maps tool actions back into each IDE's native protocol. Tools see one event shape and one action shape regardless of which agentic IDE runs them.

## Install

```bash
npm install @cmoniq/cmoniq-ide-adapter
```

Requires Node.js >= 22.

## Usage

```ts
import { createClaudeCodeAdapter, runHook } from "@cmoniq/cmoniq-ide-adapter"

const result = await runHook({
  adapter: createClaudeCodeAdapter(),
  tools: [],
  payload: JSON.parse(rawPayload),
})

if (result.stdout) process.stdout.write(result.stdout)
```

`runHook` returns the stdout payload for the IDE, the normalized `event`, the IDE-specific `answer`, and per-tool handoff `outcomes` at the last observable host boundary. Payloads with an unknown shape drop the event with a structured `WARN` log naming the IDE, version, and missing field.

## API

| Export | Purpose |
| :--- | :--- |
| `AGENTIC_IDES`, `AgenticIde` | Canonical list and union type of supported agentic IDEs (`opencode`, `claude-code`, `codex`, `antigravity`) |
| `createOpenCodeAdapter()` | Adapter for OpenCode hook payloads and responses |
| `createClaudeCodeAdapter()` | Adapter for Claude Code hook payloads and responses |
| `createCodexAdapter()` | Adapter for Codex CLI and desktop hook payloads and responses |
| `createAntigravityAdapter()` | Adapter for Antigravity hook payloads and responses |
| `runHook(input)` | Translate a hook payload, dispatch to tools, run optional `commitAnswer` at the last host boundary, notify `Tool.onHandoff`, and format the IDE response (`stdout`, `event`, `answer`, `outcomes`) |
| `dispatchEvent(event, tools)` | Dispatch a normalized event to tools stably sorted by ascending `Tool.order` (default `0`), collect actions, report per-tool `outcomes` (`emitted`, `replaced`, `uncarried`, `unconfirmed`, `failed`), and notify each originating tool's optional `onHandoff` callback |
| `ToolHandoffOutcome`, `ActionHandoffOutcome`, `HandoffBoundary`, `ActionHandoffStatus`, `HookAnswerCommit` | Generic per-tool handoff outcome contract distinguishing confirmed host emission (`hook-answer`, `stdout-write`, `synthetic-write`, `result-mutation`, `compaction-system`, `permission-assert`, `compact-call`, `refusal-throw`) from `uncarried`, `unconfirmed`, and `failed` actions without parsing tool-specific IDs or prompt text |
| `ToolEventContext` | Capabilities the dispatcher hands to a tool: `canSay` (the IDE can carry a text at the event) and `supportsContextMarks` (the IDE reads the context-section landmark markers) |
| `orderTools(tools)` | Stably sort tools by ascending `Tool.order` (default `0`, lower runs first) |
| `loadRegisteredIdeTools(options?)` | Load enabled `ideHooks` factories from `~/.config/cmoniq/cmoniq-tools.json` (skipping `enabled: false` tools and hooks), tagged with owning tool key and sorted by `Tool.order` |
| `readRegisteredIdeHooks(options?)` | Read enabled `ideHooks` entries from the Cmoniq tools registry |
| `isRuntimeToggleEnabled(options?)`, `readCachedCmoniqToolsRegistry(env?, logger?)` | Evaluate live mtime-cached global, per-IDE, per-tool, and `CMONIQ_DISABLED=1` runtime toggles without reloading IDEs |
| `cmoniqToolsPath(env?)` | Resolve the path to `cmoniq-tools.json` (`CMONIQ_TOOLS_FILE` > `XDG_CONFIG_HOME`) |
| `resolveCommandSession(options?)`, `detectAgenticIde(env?, options?)`, `agentSessionOf(env?)`, `isAgentEnvironment(env?)`, `formatUnknownSessionInstruction(hint?)` | Resolve a shell command's or MCP call's session ID and `agenticIde` across OpenCode, Claude Code, Antigravity, and Codex (explicit arg -> IDE env vars -> `session/<slug>` worktree branch -> actionable unknown-session instruction) |
| `focusWorkOwner(env?)`, `resolveAbilityCatalog(options?)`, `discoverNativeIdeSkills(ide, env?)`, `focusWorkDescription(env?, ide?)`, `runFocusWork(args, options)` | Single-offer `focus_work` ownership (`"rattorney" \| "rizzstructions" \| "none"`), `abilities.json` catalog lookup with the session-scoped native IDE `SKILL.md` fallback when `rizzstructions` is absent/disabled, and session focus execution |
| `shellCommandWrites(command, isExempt?)` | Judge a shell command the way a shell reads it (quotes, escapes, substitutions, heredocs, redirections): `true` when it creates, changes or deletes something, or runs a program whose effect nobody can see - the command in the text of `env -S` and the program in a setting of `git -c` among them. Every tool that gates writes gets the same answer apart from the commands that the tool explicitly exempts via `isExempt` |
| `readShellText(command)`, `splitShellCommands(text)`, `shellWords(command)`, `takeRedirections(command)`, `unwrapInvocation(words)` | The parts of that reader: a command without its substitutions and heredocs, its single commands, their words and redirections, and the program behind a wrapper such as `timeout` or `env` |
| `isWritingTool(tool)`, `isShellTool(tool)`, `mcpServerOf(tool)`, `shellCommandOf(input)` | Recognize a tool that writes a file or runs a command under its name in any IDE, the MCP server of a tool, and the command in the arguments of a call |
| `installIdePlugin(options?)` | Install the `cmoniq-ide-adapter` plugin slot into detected IDEs without mutating existing IDE settings; an older version that replaces a newer one is installed with a `WARNING:` on stderr |
| `inspectIdePlugins(options?)` | Read-only check of plugin slot status across installed IDEs |
| `checkClaudeToolSearchEnv(env?)` | Advisory diagnostic warning when `ANTHROPIC_BASE_URL` targets a non-Anthropic endpoint without `ENABLE_TOOL_SEARCH=false` |
| `createOpenCodeProgram(ctx)` | Register OpenCode hooks, bus event translation, and log rotation; returns teardown |
| `createOpenCodeToolHost(ctx, fallbackDirectory?, env?)`, `createHookToolHost(ide, options?)`, `configuredMcpServers(ide, env?)` | Create a per-IDE `ToolHost` resolving session worktree directories and configured MCP servers across OpenCode, Claude Code, Codex, and Antigravity |
| `createOpenCodeEventTranslator()` | Translate OpenCode V2 server bus events into canonical adapter events |
| `createLifecycleEventsTool()` | Record lifecycle events into a bounded, rotated `lifecycle-events.log` |
| `setupSessionWorktree(port)` | Wire IDE-side worktree strategy and post-landing cleanup through a host port |
| `writeSessionEnv(sessionId, envFile)` | Write `RATTORNEY_SESSION_ID` and `RATTORNEY_PROGRAM=claude-code` into the Claude Code hook environment file |
| `startHookDaemon(options)`, `sendHookToDaemon(...)` | Warm local Unix-socket hook daemon used lazily by subprocess IDE slots (invalidates automatically on build/config changes, auto-exits when idle, fails open cold; set `CMONIQ_HOOK_DAEMON=off` to disable) |
| `parseClaudeStatusLineInput`, `formatClaudeStatusLine`, `parseClaudeStreamJsonInput`, `streamClaudeStreamJson`, `wireClaudeStatusLine`, `unwireClaudeStatusLine`, `readClaudeStatusLineState`, `pipeSnapshotToQuotapus` | IDE-specific Claude Code quota parsers (`statusLine` JSON and bounded `stream-json` NDJSON), non-destructive `~/.claude/settings.json` `statusLine` wiring (with legacy migration), and subprocess piping to `quotapus sync-quota --from-stdin` |

## Events and actions

| Event kind | When it fires |
| :--- | :--- |
| `session.start` | An agent session starts |
| `prompt` | A prompt reaches the session (carries `origin`: `user`, `program`, or `unknown`; classifies Antigravity wakeups — skipping hook-injected `SYSTEM_SDK` steps — Codex app-generated suggestions, Claude Code `<task-notification>` / `<cross-session-message>` / `[Cross-session idle notice]` envelopes, and headless `ses_taskybara-*` OpenCode batch sessions as `program`) |
| `tool.before` | The agent is about to invoke a tool (carries the tool name - `mcp__<server>__<tool>` for a tool of an MCP server in every IDE -, the path, the command, the arguments of the call, and the working directory of the session) |
| `tool.after` | A tool call completed (carries the same fields as `tool.before` plus the result text, and worktree-attributed `changedPaths` — including `[]` on zero-diff calls in dedicated session worktrees while omitting the field in shared checkouts, and excluding already-dirty files whose on-disk content did not change during `git commit` and files that a merge, a rebase or a reset brings in from commits of others) |
| `compaction.before` | The IDE is about to compact context |
| `compaction.after` | The IDE finished compacting context |
| `session.end` | The agent session ends |
| `observation` | Observational telemetry delivered only to tools declaring `observational: true` |

| Action kind | Effect in the IDE |
| :--- | :--- |
| `say` | Inject text into the session (in Antigravity, a text of a tool call comes before the next call of the model) |
| `attach` | Attach text next to a tool call result (in Antigravity, before the next call of the model) |
| `refuse` | Block the tool call with a reason read by the agent |
| `ask` | Prompt the user to approve the tool call |
| `withdraw` | Remove previously injected text from the session |
| `inform-compaction` | Pass guidance to context compaction |
| `trigger-compaction` | Request programmatic session compaction (carried natively by OpenCode via `ctx.session.compact`; reported as uncarried on Claude Code, Codex, and Antigravity so tools can fall back cleanly) |

An action that an IDE cannot execute is never simulated silently: the adapter notifies the requesting tool with the unsupported action name and IDE so the tool can choose a fallback.

### Per-tool handoff outcomes & boundary guarantees

Every tool may implement an optional `onHandoff(outcome: ToolHandoffOutcome)` callback (existing tools without `onHandoff` stay compatible), and both `dispatchEvent` and `runHook` return `outcomes` in tool dispatch order.

- **What each `HandoffBoundary` proves:** `hook-answer` (encoded into the final native hook response), `stdout-write` (written by the CLI hook stdout committer), `synthetic-write` (OpenCode `ctx.session.synthetic` resolved), `result-mutation` (`input.result` updated on OpenCode `tool:execute.after`), `compaction-system` (`compaction.system` appended on OpenCode `compaction`), `permission-assert` (OpenCode `ctx.permission.assert` resolved), `compact-call` (OpenCode `ctx.session.compact` resolved), `next-model-call` (Antigravity: ide-adapter keeps the text of a tool call and puts it into the session before the next call of the model), and `refusal-throw` (OpenCode `tool:execute.before` refusal thrown). **No boundary claims that the host model read or followed the text.**
- **Unconfirmed vs. success:** a missing OpenCode `synthetic` / `compact` / `permission.assert` writer, an unattachable tool result, empty text, a decision shadowed by an earlier `refuse`, or an action skipped after a refusal reports `unconfirmed` (`boundary: "none"`), never `emitted`.
- **Guard and log safety:** failures in `Tool.report()` or `Tool.onHandoff()` are isolated per tool, never alter a guard refusal, and log only safe structural fields (`ide`, `tool`, `action`/`event_kind`, `error_name`, `error_code`) without prompt or action text.
- **Consumer compatibility & rollout:** minimum compatible release is `@cmoniq/cmoniq-ide-adapter >= 0.17.0` (additive minor release). Roll out in order: (1) release `ide-adapter >= 0.17.0`, (2) refresh installed IDE plugin slots (`wotter update` / `installIdePlugin`) so hook scripts pass `commitAnswer`, (3) release consumers requiring `onHandoff` / `outcomes` while treating legacy hosts without `onHandoff` as unconfirmed.

## Runtime off-switch & per-IDE toggles

`runHook`, `dispatchEvent`, and OpenCode's built-in bus handlers (`lifecycle-events-logging`, `session-worktree`) evaluate `~/.config/cmoniq/cmoniq-tools.json` live via an inode/mtime cache (plus `CMONIQ_DISABLED=1` for subprocess hooks and forwarded warm-daemon calls). Toggling top-level `enabled: false`, `ides[ide].enabled: false`, `tools[tool].enabled: false`, or `tools[tool].ides[ide]: false` takes effect immediately without mutating IDE config files or restarting OpenCode. Built-in adapter tools (`lifecycle-events-logging`, `telemetry-usage`, `session-worktree`, `agent-settings`) mute alongside registered tools.

## Local usage bookkeeping & pre-idle check-ins

`createTelemetryUsageTool()` (`telemetry-usage`, wired alongside `lifecycle-events-logging`) records `tool.before`/`tool.after` `inFlightCommandAt` timestamps, human prompt returns, and clean `session.end` events into `$XDG_STATE_HOME/cmoniq/usage-state.json` (fail-open, strictly local). When a shell command creates a PR (`gh pr create`, `glab mr create`, or `tea pr create` exiting with status `0`), it evaluates the pre-idle check-in gate and attaches one non-blocking advisory on IDEs carrying `attach` (staying silent on Antigravity).

## CLI

`ide-adapter` ships five CLI groups reading from `~/.config/cmoniq/cmoniq-tools.json` across Antigravity, Claude Code, Codex, and OpenCode:

```bash
# Ask the command what it does
ide-adapter --help                              # or: ide-adapter -h
ide-adapter --version                           # or: ide-adapter -V
ide-adapter settings --help                     # every group answers with its own usage

# Agent permissions
ide-adapter settings plan     # show tool and personal proposals with per-IDE translations
ide-adapter settings approve  # write the approved lock and merge it into Antigravity, Claude Code, and Codex
ide-adapter settings status   # report pending proposals and per-IDE drift
ide-adapter settings adopt    # remove Antigravity grants already covered by an approved rule

# Opt-in MCP server wiring (from tool mcpServer declarations)
ide-adapter mcp plan          # show declared Cmoniq MCP servers and per-IDE drift (read-only)
ide-adapter mcp wire          # merge owned Cmoniq MCP servers into Claude Code, Antigravity, and Codex
ide-adapter mcp unwire        # remove owned Cmoniq MCP servers without touching user-configured servers
ide-adapter mcp status        # report wired/unwired state and drift across IDEs

# Registry runtime toggles (eliminates hand-editing cmoniq-tools.json)
ide-adapter tools status                              # show global, per-IDE, and per-tool enablement
ide-adapter tools enable|disable [--ide <id>] [<tool>] # update toggles atomically for a tool, an IDE, or both
ide-adapter tools disable --all                       # switch every tool off in every IDE (undo: tools enable)

# IDE quota statusLine wiring and passive stream ingestion (forwards to quotapus sync-quota --from-stdin)
ide-adapter quota status [--ide claude-code] [--json] # inspect Claude Code statusLine ownership
ide-adapter quota wire [--ide claude-code] [--dry-run] [--json]   # non-destructively wire or migrate statusLine
ide-adapter quota unwire [--ide claude-code] [--dry-run] [--json] # remove ide-adapter/legacy statusLine (preserves custom)
ide-adapter quota ingest --ide claude-code --format <statusline|stream-json> [--print-status] [--stdout] [--dry-run] [--json]

# Environment and plugin-slot diagnostics
ide-adapter doctor [--json]                           # check IDE plugin slots and non-Anthropic Claude Code ToolSearch config
```

`--help` and `-h` print the usage of the command line on stdout and exit 0; every group (`settings`, `mcp`, `tools`, `quota`, `doctor`) answers them with its own usage.

OpenCode's `opencode.json` is never mutated by `settings approve` or `mcp wire`; both report drift so git-managed configs stay untouched.

When an agent runs the approval, you decide: Claude Code, Antigravity and OpenCode ask you first and show the entries that would be added and removed. Codex cannot ask, so the call is refused there. This holds for `settings approve` of every Cmoniq tool, for example `rizzstructions ide settings approve`, and for a `wotter` plan with `--approve-settings`. Only the command that the agent calls is read: an approval inside a script file, in another language or put together while the command runs is not recognised.

An agent cannot write the approved entries itself: a tool call that edits `~/.config/cmoniq/agent-settings.lock.json` is refused, and so is a shell command that names the file and can write. `cat ~/.config/cmoniq/agent-settings.lock.json` runs; a command with the full path of the file is always refused. The check stops mistakes, not intent: for example, it does not recognise a script file, a command on the whole folder, a pattern such as `agent-settings.*`, or any file but the first in a Codex patch.

<!-- generated: public-kit.readme-footer -->
## Documentation

| Document | What's Inside |
| :--- | :--- |
| **[`llms.txt`](llms.txt)** | Compact machine-friendly entry point for coding agents |

## License

> [!NOTE]
> Licensed under **Apache License 2.0 (`Apache-2.0`)** — free, local, open source software running on your machine.

---

<p align="center">
  <img src="./assets/cmoniq-wordmark.svg" alt="Cmoniq" height="24" />
  <br />
  <sub>Part of the <strong>Cmoniq</strong> modular AI-engineering toolset &middot; <code>@cmoniq/cmoniq-ide-adapter</code></sub>
</p>
<!-- /generated -->
