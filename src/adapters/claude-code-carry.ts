import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import type { CarriedActionOutcome, DetailedCarryResult } from "../handoff.js"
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
 * Encode carryable actions into Claude Code's native hook answer alongside one per-action
 * handoff outcome aligned with `actions` (SRQ-AIA-002, SRQ-AIA-003).
 */
export function carryClaudeCodeDetailed(
  actions: readonly Action[],
  context: CarryContext,
): DetailedCarryResult {
  const hook = hookOf(context)

  if (hook === "PreCompact") {
    const limit = PRECOMPACT_MAX_CHARS - 1
    let joined = ""
    const outcomes: CarriedActionOutcome[] = []
    for (const action of actions) {
      if (action.kind !== "inform-compaction") {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason: "not encoded in Claude Code PreCompact stdout",
        })
        continue
      }
      if (action.text.length === 0) {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason: "empty compaction instruction omitted from PreCompact stdout",
        })
        continue
      }
      const start = joined.length === 0 ? 0 : joined.length + 2
      joined = joined.length === 0 ? action.text : `${joined}\n\n${action.text}`
      const end = joined.length
      if (start >= limit) {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason: "truncated out by Claude Code PreCompact character limit",
          truncated: true,
        })
      } else if (end > limit) {
        outcomes.push({ status: "emitted", boundary: "hook-answer", truncated: true })
      } else {
        outcomes.push({ status: "emitted", boundary: "hook-answer" })
      }
    }
    const answer = joined.length >= PRECOMPACT_MAX_CHARS ? joined.slice(0, limit) : joined
    return { answer, outcomes }
  }

  // A guard refusal always wins over an ask prompt; the first refusal or first ask sets the decision.
  const firstRefusalIndex = actions.findIndex((action) => action.kind === "refuse")
  const firstAskIndex = actions.findIndex((action) => action.kind === "ask")
  const winningDecisionIndex = firstRefusalIndex >= 0 ? firstRefusalIndex : firstAskIndex

  const texts: string[] = []
  const outcomes: CarriedActionOutcome[] = []
  const hookSpecific: Record<string, unknown> = { hookEventName: hook }

  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i]!
    if (action.kind === "say" || action.kind === "attach") {
      if (action.text.length > 0) {
        texts.push(action.text)
        outcomes.push({ status: "emitted", boundary: "hook-answer" })
      } else {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason: "empty text omitted from additionalContext",
        })
      }
      continue
    }
    if (action.kind === "refuse" || action.kind === "ask") {
      if (i === winningDecisionIndex) {
        hookSpecific.permissionDecision = action.kind === "refuse" ? "deny" : "ask"
        hookSpecific.permissionDecisionReason = action.reason
        outcomes.push({ status: "emitted", boundary: "hook-answer" })
      } else {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason:
            firstRefusalIndex >= 0
              ? "superseded by a refusal decision in the same hook answer"
              : "superseded by an earlier ask decision in the same hook answer",
        })
      }
      continue
    }
    outcomes.push({
      status: "unconfirmed",
      boundary: "none",
      reason: "not encoded in Claude Code hookSpecificOutput",
    })
  }

  const text = texts.join("\n\n")
  if (text.length > 0) hookSpecific.additionalContext = text
  const answer = Object.keys(hookSpecific).length === 1 ? undefined : { hookSpecificOutput: hookSpecific }
  return { answer, outcomes }
}

/**
 * The answer Claude Code takes for the actions it can carry.
 *
 * A text goes into the context as `additionalContext`, a veto as the decision of the hook,
 * and the instruction of a compaction is the stdout of the hook.
 */
export function carryClaudeCode(actions: readonly Action[], context: CarryContext): unknown {
  return carryClaudeCodeDetailed(actions, context).answer
}

/** The hook of the event, taken from the payload when it carries it. */
function hookOf(context: CarryContext): string {
  const payload = asRecord(context.payload)
  const hook = payload ? readString(payload, "hook_event_name") : undefined
  // An observation carries no hook of the interface: it is only written into the log.
  return hook ?? HOOK_OF_EVENT[context.event.kind] ?? "Unknown"
}
