import type { Action } from "./actions.js"
import type { AgenticIde, Event } from "./events.js"
import type { DetailedCarryResult } from "./handoff.js"

/**
 * The translation of a payload: the event it carries, or the field it does not carry.
 *
 * An unknown shape drops the event: the line names the agentic IDE, its version and the
 * field the payload did not carry (SRQ-AIA-004).
 *
 * A payload of a shape the adapter knows but that carries no event - a hook that fires
 * again for the same turn - gives no event and no complaint.
 */
export type Translation =
  | { readonly ok: true; readonly event: Event | null }
  | { readonly ok: false; readonly missingField: string; readonly detail?: string }

/** What the adapter needs to shape the answer of the agentic IDE. */
export interface CarryContext {
  /** The event of the payload. */
  readonly event: Event
  /** The payload of the agentic IDE - the adapter reads the fields the event does not carry. */
  readonly payload: unknown
  /** The environment of the hook - `process.env` when it is left out. */
  readonly env?: NodeJS.ProcessEnv
}

/**
 * The texts of tool calls that wait for the next call of the model, for an agentic IDE that
 * takes no text at a tool call (SRQ-AIA-027).
 */
export interface HeldTexts {
  /** Take the waiting texts, oldest first - none when the payload does not come before a model call. */
  take(payload: unknown, env: NodeJS.ProcessEnv): readonly string[]
  /** The answer that puts the texts into the session at a payload that carries no event. */
  answer(texts: readonly string[]): unknown
}

/**
 * The adapter of one agentic IDE: it translates the payload of that IDE into the events of
 * the interface and carries the actions of the tools into the answers that IDE takes.
 */
export interface Adapter {
  /** The agentic IDE the adapter serves. */
  readonly ide: AgenticIde
  /** The version of the agentic IDE the adapter was written for. */
  readonly version: string
  /**
   * Whether the IDE reads the context-section landmark markers of squirrelevant.
   *
   * Codex and Antigravity read the text of a tool as it is and set false, so the tools leave
   * the landmark boilerplate out of the text they inject. Defaults to true when omitted.
   */
  readonly supportsContextMarks?: boolean
  /** The event of a payload. */
  translate(payload: unknown): Translation
  /** Why the agentic IDE cannot carry the action at this event - undefined when it can. */
  cannotCarry(action: Action, event: Event): string | undefined
  /** The answer the agentic IDE takes for the actions it can carry. */
  carry(actions: readonly Action[], context: CarryContext): unknown | Promise<unknown>
  /**
   * Optional detailed carry returning both the native IDE answer and one per-action outcome
   * aligned with `actions` (SRQ-AIA-002, SRQ-AIA-003). Custom adapters that omit this method
   * continue working via `carry()`.
   */
  carryWithOutcomes?(
    actions: readonly Action[],
    context: CarryContext,
  ): DetailedCarryResult | Promise<DetailedCarryResult>
  /** Only for an agentic IDE that takes no text at a tool call: the texts that wait. */
  readonly heldTexts?: HeldTexts
}
