---
title: "UC-AIA-001 — Connect a tool once and have it work in every agentic IDE"
sidebar_position: 1
description: "Connect a tool once and have it work in every agentic IDE"
draft_state: ai-generated
---

# UC-AIA-001 — Connect a tool once and have it work in every agentic IDE

> **Status:** Partly implemented. The rows SRQ-AIA-001, 002, 003, 006, 007, 008, 009, 015, 016, 017,
> 018 and 020 are implemented; the rows SRQ-AIA-011 and 019 are partial; the rows SRQ-AIA-012, 013 and
> 014 are open.
>
> **Required by:** [PRQ-AIA-001](../intent/PRQ-AIA-001-the-tools-of-simon-ide-reach-every-agentic-ide-through-one-interface.md)

- **Primary actor:** the developer, as the author of a tool. **Supporting actors:** the agentic IDEs.
- **Story:** Simon writes the read budget to rattorney once against the events and actions, and
  rattorney works in OpenCode, Claude Code and Antigravity without a line that names OpenCode,
  Claude Code or Antigravity.
- **Basic flow:** 1. The developer writes the tool once against the events and actions. 2. The agentic IDE
  reaches that moment of a session. 3. The adapter hands the event to the tool. 4. The tool answers
  with actions. 5. The adapter carries the actions out in the agentic IDE.
- **Alternative flow:** 5a. The agentic IDE cannot carry an action: the tool learns which action and which
  agentic IDE, and decides what to do instead.

The rows are SRQ-AIA-001, 002, 003, 006, 007, 008, 009, 011, 012, 013, 014, 015, 016, 017, 018, 019 and
020 in [the system requirements](../system-requirements/ide-adapter.md).
