---
title: "UC-AIA-002 — Learn at once when an agentic IDE no longer fits its adapter"
sidebar_position: 2
description: "Learn at once when an agentic IDE no longer fits its adapter"
draft_state: ai-generated
---

# UC-AIA-002 — Learn at once when an agentic IDE no longer fits its adapter

> **Status:** Implemented. The rows SRQ-AIA-004, 005 and 010 are implemented.
>
> **Required by:** [PRQ-AIA-001](../intent/PRQ-AIA-001-the-tools-of-workspace-ide-reach-every-agentic-ide-through-one-interface.md)

- **Primary actor:** the developer.
- **Story:** OpenCode is upgraded and renames a field of its payload. Instead of rattorney falling back in
  silence, the developer sees a WARN line naming OpenCode, its version and the field.
- **Basic flow:** 1. An agentic IDE hands its plugin a payload. 2. The adapter does not know its shape.
  3. The developer learns of it from a WARN line, and no tool acts on a guessed event.
- **Alternative flow:** 1a. An agentic IDE is installed but its plugin is not: the developer learns of it from
  the check of the installation.

The rows are SRQ-AIA-004, 005 and 010 in [the system requirements](../system-requirements/ide-adapter.md).
