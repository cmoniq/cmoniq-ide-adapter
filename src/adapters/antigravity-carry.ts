import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import { formatCarryFailureReason, type CarriedActionOutcome, type DetailedCarryResult } from "../handoff.js"
import { holdText } from "./antigravity-held-texts.js"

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

/** The answer that puts the texts into the session as system messages. */
export function answerWithTexts(texts: readonly string[]): AntigravityAnswer {
  return { injectSteps: texts.map((text) => ({ systemMessage: { systemMessage: text } })) }
}

function isToolCall(event: Event): boolean {
  return event.kind === "tool.before" || event.kind === "tool.after"
}

/** Why Antigravity cannot carry the action at this event - undefined when it can. */
export function antigravityCannotCarry(action: Action, event: Event): string | undefined {
  switch (action.kind) {
    case "say":
      return event.kind === "session.start" || event.kind === "prompt" || isToolCall(event)
        ? undefined
        : "Antigravity takes a text at a session start, a prompt and a tool call only"
    case "refuse":
      return event.kind === "tool.before"
        ? undefined
        : "Antigravity refuses a tool call before it runs"
    case "ask":
      return event.kind === "tool.before"
        ? undefined
        : "Antigravity asks the developer for a tool call only before the call runs"
    case "attach":
      return event.kind === "tool.after"
        ? undefined
        : "Antigravity takes a text about the result of a tool call only after the call"
    case "inform-compaction":
      return "Antigravity documents no hook of a compaction"
    case "trigger-compaction":
      return "Antigravity cannot trigger compaction programmatically from a hook"
    case "withdraw":
      return "the transcript of Antigravity keeps every text"
  }
}

/** Keep a text of a tool call for the next call of the model, whatever the other actions do. */
function holdForNextModelCall(text: string, context: CarryContext): CarriedActionOutcome {
  if (text.length === 0) return { status: "unconfirmed", boundary: "none", reason: "empty text is not kept" }
  try {
    holdText(context.event.sessionId, text, context.env ?? process.env)
    return { status: "emitted", boundary: "next-model-call" }
  } catch (error) {
    return { status: "failed", boundary: "none", reason: formatCarryFailureReason(error) }
  }
}

/**
 * Encode carryable actions into Antigravity's native hook answer alongside one per-action
 * handoff outcome aligned with `actions` (SRQ-AIA-002, SRQ-AIA-003).
 *
 * The hooks of a tool call take no text, so a text of a tool call waits for the next call of
 * the model (SRQ-AIA-027).
 */
export function carryAntigravityDetailed(
  actions: readonly Action[],
  context: CarryContext,
): DetailedCarryResult {
  const texts: string[] = []
  const held = isToolCall(context.event)
  const firstRefusalIndex = actions.findIndex((action) => action.kind === "refuse")
  const firstAskIndex = actions.findIndex((action) => action.kind === "ask")
  const winningDecisionIndex = firstRefusalIndex >= 0 ? firstRefusalIndex : firstAskIndex

  let decision: AntigravityAnswer["decision"]
  let reason: string | undefined
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i]!
    if (action.kind === "say" && action.text.length > 0 && !held) {
      texts.push(action.text)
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

  const emittedSteps = texts.length > 0
  const outcomes: CarriedActionOutcome[] = actions.map((action, i) => {
    if (held && (action.kind === "say" || action.kind === "attach")) {
      return holdForNextModelCall(action.text, context)
    }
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
    ? answerWithTexts(texts)
    : decision
      ? { decision, reason }
      : undefined
  return { answer, outcomes }
}

/**
 * Carry the actions of the tools into the answer of Antigravity.
 *
 * A text reaches the agent as an injected system message, a text of a tool call before the next
 * call of the model; a refusal stops the tool call with its reason.
 */
export function carryAntigravity(
  actions: readonly Action[],
  context: CarryContext,
): AntigravityAnswer | undefined {
  return carryAntigravityDetailed(actions, context).answer as AntigravityAnswer | undefined
}
