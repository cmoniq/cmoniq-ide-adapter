import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"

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
 * Carry the actions of the tools into the answer of Antigravity.
 *
 * A text reaches the agent as an injected system message; a refusal stops the tool call
 * with its reason.
 */
export function carryAntigravity(
  actions: readonly Action[],
  _context: CarryContext,
): AntigravityAnswer | undefined {
  const steps: AntigravityStep[] = []
  let decision: AntigravityAnswer["decision"]
  let reason: string | undefined
  for (const action of actions) {
    switch (action.kind) {
      case "say": {
        steps.push({ systemMessage: { systemMessage: action.text } })
        break
      }
      case "refuse": {
        decision = "deny"
        reason = action.reason
        break
      }
      case "ask": {
        // Antigravity asks the developer: the decision "ask" puts the question to him, the
        // decision "force_ask" puts it to him even when the permissions of the CLI would carry
        // the call out.
        decision = action.forced ? "force_ask" : "ask"
        reason = action.reason
        break
      }
      case "attach":
      case "inform-compaction":
      case "trigger-compaction":
      case "withdraw": {
        // The dispatcher never carries them: the adapter cannot carry these actions.
        break
      }
    }
  }
  if (steps.length > 0) return { injectSteps: steps }
  if (decision) return { decision, reason }
  return undefined
}
