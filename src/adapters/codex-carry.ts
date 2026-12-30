import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import type { CarriedActionOutcome, DetailedCarryResult } from "../handoff.js"
import { asRecord, readString } from "./claude-code-translate.js"

/** The hooks of Codex the interface uses, and the event each of them carries. */
const HOOK_OF_EVENT: Readonly<Partial<Record<Event["kind"], string>>> = {
  "session.start": "SessionStart",
  prompt: "UserPromptSubmit",
  "tool.before": "PreToolUse",
  "tool.after": "PostToolUse",
  "compaction.before": "PreCompact",
  "compaction.after": "PostCompact",
  "session.end": "SessionEnd",
}

/**
 * The events at which Codex takes a text into the session: the hooks whose answer carries
 * `additionalContext`. PostCompact answers only with whether Codex goes on.
 */
const SAY_EVENTS: ReadonlySet<Event["kind"]> = new Set(["session.start", "prompt", "tool.before", "tool.after"])

/** Why Codex cannot carry the action at this event - undefined when it can carry it. */
export function codexCannotCarry(action: Action, event: Event): string | undefined {
  switch (action.kind) {
    case "say": {
      if (SAY_EVENTS.has(event.kind)) return undefined
      return `Codex takes no text into the session at a ${event.kind}`
    }
    case "attach": {
      if (event.kind === "tool.after") return undefined
      return "Codex attaches a text to the result of a tool call only"
    }
    case "refuse": {
      if (event.kind === "tool.before") return undefined
      return "Codex vetoes a tool call only before the call runs"
    }
    case "ask":
      return "Codex rejects the decision ask at PreToolUse - the run of the hook fails - so a tool cannot put a question to the developer"
    case "withdraw":
      return "the transcript of Codex keeps every text: it cannot be taken out of the context"
    case "inform-compaction":
      return "Codex takes no instruction for the summary of a compaction: PreCompact can only stop it"
    case "trigger-compaction":
      return "Codex cannot trigger compaction programmatically from a hook"
  }
}

/**
 * Encode carryable actions into Codex's native hook answer alongside one per-action handoff
 * outcome aligned with `actions` (SRQ-AIA-002, SRQ-AIA-003).
 */
export function carryCodexDetailed(
  actions: readonly Action[],
  context: CarryContext,
): DetailedCarryResult {
  const hookSpecific: Record<string, unknown> = { hookEventName: hookOf(context) }
  const firstRefusalIndex = actions.findIndex((action) => action.kind === "refuse")
  const texts: string[] = []
  const outcomes: CarriedActionOutcome[] = []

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
    if (action.kind === "refuse") {
      if (i === firstRefusalIndex) {
        hookSpecific.permissionDecision = "deny"
        hookSpecific.permissionDecisionReason = action.reason
        outcomes.push({ status: "emitted", boundary: "hook-answer" })
      } else {
        outcomes.push({
          status: "unconfirmed",
          boundary: "none",
          reason: "superseded by an earlier refusal decision in the same hook answer",
        })
      }
      continue
    }
    outcomes.push({
      status: "unconfirmed",
      boundary: "none",
      reason: "not encoded in Codex hookSpecificOutput",
    })
  }

  const text = texts.join("\n\n")
  if (text.length > 0) hookSpecific.additionalContext = text
  const answer = Object.keys(hookSpecific).length === 1 ? undefined : { hookSpecificOutput: hookSpecific }
  return { answer, outcomes }
}

/**
 * The answer Codex takes for the actions it can carry.
 *
 * A text goes into the context as `additionalContext`, a veto as the permission decision of
 * PreToolUse - the shape Codex shares with Claude Code.
 */
export function carryCodex(actions: readonly Action[], context: CarryContext): unknown {
  return carryCodexDetailed(actions, context).answer
}

/** The hook of the event, taken from the payload when it carries it. */
function hookOf(context: CarryContext): string {
  const payload = asRecord(context.payload)
  const hook = payload ? readString(payload, "hook_event_name") : undefined
  return hook ?? HOOK_OF_EVENT[context.event.kind] ?? "Unknown"
}
