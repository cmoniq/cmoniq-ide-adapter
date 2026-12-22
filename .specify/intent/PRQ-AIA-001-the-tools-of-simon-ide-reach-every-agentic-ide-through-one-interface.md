---
title: "PRQ-AIA-001 — The tools of simon-workbench reach every agentic IDE through one interface"
sidebar_position: 1
description: "Every tool of simon-workbench reaches OpenCode, Claude Code, Codex and Antigravity through one interface."
draft_state: ai-generated
---

# PRQ-AIA-001 — The tools of simon-workbench reach every agentic IDE through one interface

> **Vision:** [VIS-AIA-001](../vision/VIS-AIA-001-ide-agnostic-agent-tooling.md)

## Statement

The tools of simon-workbench shall reach every agentic IDE that the developer uses through one interface.

## Rationale

Simon: *"there shall be an abstraction layer that exposes a single interface for all my tools to implement
against, then this abstraction layer shall handle each agent ide (opencode/claude/antigravity)."*

Today each tool reaches each agentic IDE on its own, and a change of an agentic IDE breaks each tool separately
and without a word: after the upgrade to OpenCode V2, rattorney's read-budget countdown looked for a field that
no longer exists and fell back to a separate message on all 11 countdowns of the live test, while its tests,
built on the old payload, kept passing. On this machine the Antigravity CLI ran without any tool of simon-workbench,
and nothing said so. Harness plugins (such as session-worktree) existed only for OpenCode.

Simon on the placement: *"rizzstructions just edits the context, there could be other features that would need
agent ide adapters"*. On compaction: *"I specifically want to inform the compaction!"*

## Scope

**In this version:** the agentic IDEs OpenCode, Claude Code, Codex and Antigravity; the tools
rizzstructions, rattorney, the session-worktree tool and lifecycle-events-logging.

**Not a goal:** tools outside simon-workbench, and finding tools at runtime. Simon:

> *"the adapter shall just be used for implementations of simon_ide, not be discovered dynamically"*

simon-workbench shall use ide-adapter only for the implementations of simon-workbench, and simon-workbench
shall not discover ide-adapter dynamically.

**Not in scope:** MCP-native tools; MCP-native tools reach every agentic IDE through MCP and
`02_configs/mcp/servers.json`. The commit gate (git hooks) and the model gateway (squirrelevant) stay
out of scope as well.

## Success evidence

- The read-budget countdown rides on the result of the read in OpenCode, Claude Code and Codex.
- WHEN a tool returns an `ask` or a `refuse` action, ide-adapter shall carry out the action in the
  native form of the agentic IDE of the session. Codex carries the `refuse` action and rejects the
  action `ask` - the run of a hook that answers `ask` fails in Codex - so the question of the
  developer reaches only OpenCode, Claude Code and Antigravity.
- After an upgrade of an agentic IDE that changes a payload, the change shows up as a WARN line, not as a tool
  that quietly stops working.

[UC-AIA-001](../use-cases/UC-AIA-001-connect-a-tool-once-and-have-it-work-in-every-agentic-ide.md) and
[UC-AIA-002](../use-cases/UC-AIA-002-learn-at-once-when-an-agentic-ide-no-longer-fits-its-adapter.md), and their
system requirements.
