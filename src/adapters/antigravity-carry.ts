import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import type { CarriedActionOutcome, DetailedCarryResult } from "../handoff.js"

/** The answer of Antigravity: the keys the CLI reads, and nothing else. */
export interface AntigravityAnswer {
  /** The steps the agent takes next - a text reaches the agent as a system message. */
  readonly injectSteps?: readonly AntigravityStep[]
  /** The decision of the CLI about a tool call: `deny` refuses it. */
  readonly decision?: "allow" | "deny" | "ask" | "force_ask"
  /** The reason the agent reads. */
  readonly reason?: string
}

/** A step of Antigravity: the system message carries the text. */
interface AntigravityStep {
  readonly systemMessage: { readonly systemMessage: string }
}

/** Why Antigravity cannot carry the action at this event - undefined when it can. */
export function antigravityCannotCarry(action: Action, event: Event): string | undefined {
  switch (action.kind) {
    case "say":
      return event.kind === "session.start" || event.kind === "prompt"
        ? undefined
        : "Antigravity speaks in the hooks of the session and of the invocation"
    case "refuse":
      return event.kind === "tool.before"
        ? undefined
        : "Antigravity refuses a tool call before it runs"
    case "ask":
      return event.kind === "tool.before"
        ? undefined
        : "Antigravity asks the developer for a tool call only before the call runs"
    case "attach":
      // The PostToolUse hook of Antigravity can only replace the result of the call.
      return "Antigravity replaces the result of a tool call, it does not add to it"
    case "inform-compaction":
      return "Antigravity documents no hook of a compaction"
    case "trigger-compaction":
      return "Antigravity cannot trigger compaction programmatically from a hook"
    case "withdraw":
      return "the transcript of Antigravity keeps every text"
  }
}

/**
 * Encode carryable actions into Antigravity's native hook answer alongside one per-action
 * handoff outcome aligned with `actions` (SRQ-AIA-002, SRQ-AIA-003).
 */
export function carryAntigravityDetailed(
  actions: readonly Action[],
  _context: CarryContext,
): DetailedCarryResult {
  const steps: AntigravityStep[] = []
  const firstRefusalIndex = actions.findIndex((action) => action.kind === "refuse")
  const firstAskIndex = actions.findIndex((action) => action.kind === "ask")
  const winningDecisionIndex = firstRefusalIndex >= 0 ? firstRefusalIndex : firstAskIndex

  let decision: AntigravityAnswer["decision"]
  let reason: string | undefined
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i]!
    if (action.kind === "say" && action.text.length > 0) {
      steps.push({ systemMessage: { systemMessage: action.text } })
    } else if (i === winningDecisionIndex) {
      if (action.kind === "refuse") {
        decision = "deny"
        reason = action.reason
      } else if (action.kind === "ask") {
        decision = action.forced ? "force_ask" : "ask"
        reason = action.reason
      }
    }
  }

  const emittedSteps = steps.length > 0
  const outcomes: CarriedActionOutcome[] = actions.map((action, i) => {
    if (action.kind === "say") {
      return action.text.length > 0
        ? { status: "emitted", boundary: "hook-answer" }
        : { status: "unconfirmed", boundary: "none", reason: "empty text omitted from injectSteps" }
    }
    if (action.kind === "refuse" || action.kind === "ask") {
      if (emittedSteps) {
        return {
          status: "unconfirmed",
          boundary: "none",
          reason: "omitted because Antigravity returned injectSteps",
        }
      }
      if (i === winningDecisionIndex) {
        return { status: "emitted", boundary: "hook-answer" }
      }
      return {
        status: "unconfirmed",
        boundary: "none",
        reason:
          firstRefusalIndex >= 0
            ? "superseded by a refusal decision in the same hook answer"
            : "superseded by an earlier ask decision in the same hook answer",
      }
    }
    return {
      status: "unconfirmed",
      boundary: "none",
      reason: "not encoded in Antigravity hook answer",
    }
  })

  const answer: AntigravityAnswer | undefined = emittedSteps
    ? { injectSteps: steps }
    : decision
      ? { decision, reason }
      : undefined
  return { answer, outcomes }
}

/**
 * Carry the actions of the tools into the answer of Antigravity.
 *
 * A text reaches the agent as an injected system message; a refusal stops the tool call
 * with its reason.
 */
export function carryAntigravity(
  actions: readonly Action[],
  context: CarryContext,
): AntigravityAnswer | undefined {
  return carryAntigravityDetailed(actions, context).answer as AntigravityAnswer | undefined
}
