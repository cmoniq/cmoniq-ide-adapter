import type { Action } from "../actions.js"
import type { CarryContext } from "../adapter.js"
import type { Event } from "../events.js"
import { asRecord, readString } from "./opencode-translate.js"

/**
 * The part of the context of OpenCode the adapter uses.
 *
 * The type is structural on purpose: the adapter does not depend on the SDK of OpenCode, so
 * it keeps working when the SDK changes its shape.
 */
export interface OpenCodeContext {
  /** The permission of the server: the one way a tool asks the developer. */
  permission?: {
    assert?: (input: {
      sessionID: string
      agent: string
      source: { type: "tool"; messageID: string; id: string }
      action: string
      resources?: readonly string[]
      metadata?: Record<string, unknown>
    }) => Promise<unknown>
  }
  session?: {
    /**
     * The synthetic message of a session: the one way a text reaches the model of OpenCode.
     */
    synthetic?: (input: { sessionID: string; text: string }) => Promise<unknown>
    /** Starts programmatic session compaction in OpenCode V2 when supported by the host context. */
    compact?: (input: { sessionID: string }) => Promise<unknown>
  }
}

/** What the adapter answers to OpenCode. */
export interface OpenCodeAnswer {
  /** The texts that reach the model of the session. */
  readonly say: readonly string[]
  /** The result of the tool call with the attached texts on it. */
  readonly result?: unknown
  /**
   * The instructions for the summarizer of a compaction.
   *
   * They go into the system prompt of the compaction, not into its result: a result would
   * replace the summary that OpenCode writes (SRQ-AIA-002).
   */
  readonly system: readonly string[]
  /** Reasons for which programmatic session compaction was triggered on this event. */
  readonly compacted?: readonly string[]
}

/** Why OpenCode cannot carry the action at this event - undefined when it can. */
export function openCodeCannotCarry(action: Action, event: Event): string | undefined {
  switch (action.kind) {
    case "say":
      return undefined
    case "attach":
      return event.kind === "tool.after"
        ? undefined
        : "OpenCode attaches a text to the result of a tool call"
    case "refuse":
      return event.kind === "tool.before"
        ? undefined
        : "OpenCode refuses a tool call before it runs"
    case "ask":
      return event.kind === "tool.before"
        ? undefined
        : "OpenCode asks the developer for a tool call only before the call runs"
    case "inform-compaction":
      return event.kind === "compaction.before"
        ? undefined
        : "OpenCode takes the instructions of a compaction only while it compacts"
    case "trigger-compaction":
      return event.kind === "prompt" ||
        event.kind === "tool.after" ||
        (event.kind === "session.end" && event.reason === "idle")
        ? undefined
        : "OpenCode starts a compaction on prompt, tool.after, or idle session end only"
    case "withdraw":
      return "the transcript of OpenCode keeps every text"
  }
}

/**
 * Carry the actions of the tools into the answer of OpenCode.
 *
 * A text reaches the model as a synthetic message of the session; a text on the result of a
 * tool call rides on the result itself; a refusal stops the tool call with its reason.
 */
export async function carryOpenCode(
  actions: readonly Action[],
  context: CarryContext,
  ctx: OpenCodeContext,
): Promise<OpenCodeAnswer> {
  const say: string[] = []
  const system: string[] = []
  const compacted: string[] = []
  let result: unknown
  for (const action of actions) {
    switch (action.kind) {
      case "say": {
        say.push(action.text)
        await ctx.session?.synthetic?.({ sessionID: context.event.sessionId, text: action.text })
        break
      }
      case "attach": {
        result = attachToResult(context.payload, action.text, result)
        break
      }
      case "refuse": {
        throw new Error(action.reason)
      }
      case "ask": {
        await askDeveloper(action, context, ctx)
        break
      }
      case "inform-compaction": {
        system.push(action.text)
        break
      }
      case "trigger-compaction": {
        if (compacted.length === 0) {
          await ctx.session?.compact?.({ sessionID: context.event.sessionId })
        }
        compacted.push(action.reason)
        break
      }
      case "withdraw": {
        // The dispatcher never carries it: the adapter cannot carry a withdrawal.
        break
      }
    }
  }
  return compacted.length > 0 ? { say, result, system, compacted } : { say, result, system }
}

/**
 * Ask the developer for the tool call.
 *
 * The permission request of OpenCode names the session, the agent and the tool call, so the
 * payload of the hook carries them - the event of the interface does not.
 */
async function askDeveloper(
  action: Extract<Action, { kind: "ask" }>,
  context: CarryContext,
  ctx: OpenCodeContext,
): Promise<void> {
  const body = bodyOf(context.payload)
  await ctx.permission?.assert?.({
    sessionID: readString(body, "sessionID") ?? context.event.sessionId,
    agent: readString(body, "agent") ?? "",
    source: {
      type: "tool",
      messageID: readString(body, "messageID") ?? "",
      id: readString(body, "id") ?? "",
    },
    action: action.action ?? "tool",
    ...(action.resources ? { resources: action.resources } : {}),
    metadata: { description: action.reason, ...(action.metadata ?? {}) },
  })
}

/** The body of the payload of the hook: the envelope carries it under "payload". */
function bodyOf(payload: unknown): Record<string, unknown> {
  const envelope = asRecord(payload)
  return asRecord(envelope?.payload) ?? envelope ?? {}
}

/**
 * Put the text on the result of the tool call.
 *
 * OpenCode V2 takes back the result that the hook changed, and the model reads its `content`
 * when that holds parts, else its `output`.
 */
function attachToResult(payload: unknown, text: string, current: unknown): unknown {
  const envelope = asRecord(payload)
  if (!envelope) return current
  const body = asRecord(envelope.payload) ?? envelope
  const result = asRecord(body.result)
  if (!result) return current
  const content = result.content
  if (Array.isArray(content)) {
    return { ...result, content: [...content, { type: "text", text }] }
  }
  if (typeof content === "string") {
    return { ...result, content: `${content}\n\n${text}` }
  }
  if (typeof result.output === "string") {
    return { ...result, output: `${result.output}\n\n${text}` }
  }
  return current
}
