# The session of a command — one answer for every IDE and every channel

Agreed with Simon on 2026-12-14 (session `af07d819`). The requirement is SRQ-AIA-012 on the page of
ide-adapter, approved on 2026-12-14 (`06_agents_working_directory/process-review/drafts/work-focus-requirements-v2.md`).

## Why

The command line and the MCP server of a tool run outside every hook. They only know what the environment or
the call tells them. Seen live on 2026-12-14 in a Claude Code session:

| Stored in rizzstructions under | Content | Sent by |
|---|---|---|
| `opencode` | the current reading | `rattorney request reading` on the command line: nothing names the IDE, so the default `opencode` applies |
| `claude-code` | the reading of the message before | the hooks, which know the IDE |

rizzstructions reads the `claude-code` state, so it always worked with the reading of the message before. The
MCP server of rattorney has the same gap.

## The interface

```ts
sessionOfCommand(env, namedSession?) → { session, ide }
```

Every command line and MCP server of a Cmoniq tool asks ide-adapter for the session of the command. None
reads `RATTORNEY_SESSION_ID || OPENCODE_SESSION_ID` itself; today rattorney does that in five places. A tool
does not know or care whether a command reached it through the shell or through MCP: the answer is the same.

## The session registry

On the first event of a session, ide-adapter records the session in its state directory: the IDE and the
working directory. Events carry the working directory (`cwd`). With the session id, every tool finds the IDE.

## Neutral names

`CMONIQ_SESSION_ID` and `CMONIQ_IDE` replace `RATTORNEY_SESSION_ID`. The fact belongs to the session, not to
one tool. The old names are still read until no tool uses them.

## How the session reaches a command: the ability of each IDE

This uses the same pattern as the discipline of the worktree (`src/tools/session-worktree/port.ts`): the rule is
the same in every IDE, the IDEs differ in what they can do, and each IDE offers what it can.

| IDE | Hand-off |
|---|---|
| OpenCode | the IDE sets `OPENCODE_SESSION_ID` itself; ide-adapter maps it |
| Claude Code | ide-adapter writes `CMONIQ_SESSION_ID` and `CMONIQ_IDE` into `CLAUDE_ENV_FILE` at the start of the session; Claude Code reads that file before every command. This extends `src/programs/claude-code-session-env.ts` |
| Antigravity | no hand-off found: no environment file, and the hooks can't rewrite a call (the answer of a hook carries only `injectSteps`, `decision` and `reason`) |

## Resolution order

ide-adapter answers in a fixed order. The order is the same for the shell and for MCP; which step succeeds
is ide-adapter's business and is tested per IDE and per channel.

1. **The session named in the call** (`--session`, or the `session` argument of an MCP call).
2. **The session environment** (`CMONIQ_SESSION_ID`, or the IDE's own variable).
3. **The worktree of the working directory.** The harness gives every session a worktree of its own, so the
   worktree in which a command runs identifies the session. That's how Antigravity is fully covered on the
   shell.
4. **Otherwise** the answer is the instruction to name the session in the command. The refusal texts of the
   gates already print the session id.

**Limit:** an MCP server that one IDE process shares between several sessions, and that runs outside the
worktrees of those sessions, learns the session only from the call. Where an IDE lets a hook rewrite the input
of a call, ide-adapter can put the session into the call; whether Claude Code allows that for MCP calls is still
to check. Antigravity can't, so such a call in Antigravity names the session itself.
