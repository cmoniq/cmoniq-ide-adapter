---
title: "UC-AIA-001 — Connect a tool once and have it work in every agentic IDE"
sidebar_position: 1
description: "Connect a tool once and have it work in every agentic IDE"
draft_state: ai-generated
---

# UC-AIA-001 — Connect a tool once and have it work in every agentic IDE

> **Status:** Partly built. SRQ-AIA-001, 002, 003, 006, 007, 008, 009,
> 011, 012, 013, 014, 015, 016, 017, 018, 019, 020, 021, 022, 024 and 025 are implemented; SRQ-AIA-026 (local live session discovery, focus/attach, and live messaging) is open.
>
> **Required by:** [PRQ-AIA-001](../intent/PRQ-AIA-001-the-tools-of-workspace-ide-reach-every-agentic-ide-through-one-interface.md)

- **Primary actor:** the developer, as the author of a tool. **Supporting actors:** the agentic IDEs.
- **Story:** The developer adds the read budget to rattorney once against the events and actions; the
  read-budget implementation in rattorney works in OpenCode, Claude Code, Codex and Antigravity
  without IDE-specific code.
- **Basic flow:** 1. The developer adds the read budget to rattorney as a response to a session event.
  2. OpenCode, Claude Code, Codex or Antigravity emits the payload for the session event. 3. ide-adapter
  translates the payload into the event and hands the event to rattorney. 4. rattorney returns actions.
  5. ide-adapter carries out the actions in the agentic IDE of the session.
- **Alternative flow:** 5a. IF an agentic IDE cannot carry an action, THEN ide-adapter shall tell
  rattorney the name of the unsupported action and the name of the agentic IDE.

The rows are SRQ-AIA-001, 002, 003, 006, 007, 008, 009, 011, 012, 013, 014, 015, 016, 017, 018, 019,
020, 021, 022, 024, 025 and 026 in [the system requirements](../system-requirements/ide-adapter.md).
