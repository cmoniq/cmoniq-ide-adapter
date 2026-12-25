import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import { asRecord, readString } from "./claude-code-translate.js"

/** The hooks of Claude Code the interface uses, and the event each of them carries. */
const HOOK_OF_EVENT: Readonly<Partial<Record<Event["kind"], string>>> = {
  "session.start": "SessionStart",
  prompt: "UserPromptSubmit",
  "tool.before": "PreToolUse",
  "tool.after": "PostToolUse",
  "compaction.before": "PreCompact",
  "compaction.after": "SessionStart",
  "session.end": "SessionEnd",
}

/** The events at which Claude Code takes a text into the session. */
const SAY_EVENTS: ReadonlySet<Event["kind"]> = new Set([
  "session.start",
  "prompt",
  "tool.before",
  "tool.after",
  "compaction.after",
])

/** The most characters the instruction of a compaction may have. */
const PRECOMPACT_MAX_CHARS = 10_000

/**
 * Why Claude Code cannot carry the action at this event - undefined when it can carry it.
 */
export function claudeCodeCannotCarry(action: Action, event: Event): string | undefined {
  switch (action.kind) {
    case "say": {
      if (SAY_EVENTS.has(event.kind)) return undefined
      return `Claude Code takes no text into the session at a ${event.kind}`
    }
    case "attach": {
      if (event.kind === "tool.after") return undefined
      return "Claude Code attaches a text to the result of a tool call only"
    }
    case "refuse": {
      if (event.kind === "tool.before") return undefined
      return "Claude Code vetoes a tool call only before the call runs"
    }
    case "ask": {
      if (event.kind === "tool.before") return undefined
      return "Claude Code asks the developer for a tool call only before the call runs"
    }
    case "withdraw": {
      return "the transcript of Claude Code keeps every text: it cannot be taken out of the context"
    }
    case "inform-compaction": {
      if (event.kind === "compaction.before") return undefined
      return "Claude Code tells the summary of a compaction only while it compacts"
    }
    case "trigger-compaction": {
      return "Claude Code cannot trigger compaction programmatically from a hook"
    }
  }
}

/**
 * The answer Claude Code takes for the actions it can carry.
 *
 * A text goes into the context as `additionalContext`, a veto as the decision of the hook,
 * and the instruction of a compaction is the stdout of the hook.
 */
export function carryClaudeCode(actions: readonly Action[], context: CarryContext): unknown {
  const hook = hookOf(context)
  const texts = actions
    .filter((action) => action.kind === "say" || action.kind === "attach")
    .map((action) => (action.kind === "say" || action.kind === "attach" ? action.text : ""))
    .filter((text) => text.length > 0)
  const refusal = actions.find((action) => action.kind === "refuse")
  const question = actions.find((action) => action.kind === "ask")

  if (hook === "PreCompact") {
    // Every instruction of the compaction goes into the stdout of the hook, joined by an
    // empty line: one instruction alone would hide the others.
    const instructions = actions
      .filter((action) => action.kind === "inform-compaction")
      .map((action) => (action.kind === "inform-compaction" ? action.text : ""))
    const instruction = instructions.join("\n\n")
    // The answer of the hook stays below the size that Claude Code takes.
    return instruction.length >= PRECOMPACT_MAX_CHARS
      ? instruction.slice(0, PRECOMPACT_MAX_CHARS - 1)
      : instruction
  }

  const hookSpecific: Record<string, unknown> = { hookEventName: hook }
  if (refusal?.kind === "refuse") {
    hookSpecific.permissionDecision = "deny"
    hookSpecific.permissionDecisionReason = refusal.reason
  }
  if (question?.kind === "ask") {
    // Claude Code asks the developer: the decision "ask" puts the question to him. The output of
    // the hook can force a prompt, so the forced question of the interface is carried the same
    // way (https://code.claude.com/docs/en/permissions.md, "Extend permissions with hooks").
    hookSpecific.permissionDecision = "ask"
    hookSpecific.permissionDecisionReason = question.reason
  }
  const text = texts.join("\n\n")
  if (text.length > 0) hookSpecific.additionalContext = text
  if (Object.keys(hookSpecific).length === 1) return undefined
  return { hookSpecificOutput: hookSpecific }
}

/** The hook of the event, taken from the payload when it carries it. */
function hookOf(context: CarryContext): string {
  const payload = asRecord(context.payload)
  const hook = payload ? readString(payload, "hook_event_name") : undefined
  // An observation carries no hook of the interface: it is only written into the log.
  return hook ?? HOOK_OF_EVENT[context.event.kind] ?? "Unknown"
}
