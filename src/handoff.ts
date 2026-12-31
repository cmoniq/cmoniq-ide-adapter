import type { Action } from "./actions.js"
import type { AgenticIde, Event } from "./events.js"
import type { Logger } from "./logging.js"

/**
 * The last observable host boundary at which `ide-adapter` confirmed an action's handoff.
 *
 * Every boundary states only what `ide-adapter` itself could observe (for example a finalized
 * CLI hook answer, a completed stdout write, or a resolved OpenCode synthetic write).
 * `"next-model-call"` is a text of a tool call that ide-adapter keeps and puts into the session
 * before the next call of the model (SRQ-AIA-027). None of these values claim that the host model read, kept, or followed the text.
 */
export type HandoffBoundary =
  | "hook-answer"
  | "stdout-write"
  | "next-model-call"
  | "synthetic-write"
  | "result-mutation"
  | "compaction-system"
  | "permission-assert"
  | "compact-call"
  | "refusal-throw"
  | "none"

/**
 * Final disposition of one action returned by a tool at the last observable host boundary:
 * - `"emitted"`: reached a confirmed host boundary (see `boundary`).
 * - `"replaced"`: original action was uncarried by the IDE, `tool.report()` returned carryable
 *   replacement(s), and at least one replacement reached `"emitted"`.
 * - `"uncarried"`: the IDE cannot carry the action and no replacement was emitted.
 * - `"unconfirmed"`: the action was carryable in principle, but the host lacked the required sink
 *   or slot (missing synthetic writer, unattachable tool result, shadowed decision, empty text, or
 *   skipped after an earlier refusal), so emission could not be confirmed.
 * - `"failed"`: carrying the action or committing the host output boundary threw an error.
 */
export type ActionHandoffStatus =
  | "emitted"
  | "replaced"
  | "uncarried"
  | "unconfirmed"
  | "failed"

/** Per-action outcome produced by an adapter's detailed carry implementation. */
export interface CarriedActionOutcome {
  readonly status: Exclude<ActionHandoffStatus, "replaced">
  readonly boundary: HandoffBoundary
  readonly reason?: string
  readonly truncated?: boolean
}

/** Detailed result of carrying a batch of actions, aligned one-for-one with input `actions`. */
export interface DetailedCarryResult {
  /** The native IDE answer (identical wire shape to `Adapter.carry`). */
  readonly answer: unknown
  /** One outcome per action in `actions`, in matching index order. */
  readonly outcomes: readonly CarriedActionOutcome[]
  /**
   * When carrying enforced a guard refusal by throwing (OpenCode `tool.before`), the refusal
   * error to re-throw after participating tools receive their per-action handoff outcomes.
   */
  readonly refusalError?: Error
}

/** Outcome of one replacement action returned by `Tool.report()`. */
export interface ReplacementActionOutcome {
  /** The replacement action returned by `Tool.report()`. */
  readonly action: Action
  /** Final disposition of the replacement action. */
  readonly status: Exclude<ActionHandoffStatus, "replaced">
  /** Last observable host boundary reached by this replacement, or `"none"`. */
  readonly boundary: HandoffBoundary
  /** Diagnostic reason when not emitted (never claims the model read it). */
  readonly reason?: string
  /** True when the host boundary truncated this action's text (for example Claude Code PreCompact). */
  readonly truncated?: boolean
}

/** Outcome of one original action returned by `Tool.handle()`. */
export interface ActionHandoffOutcome {
  /** Zero-based index of this action in the originating tool's `handle()` result. */
  readonly index: number
  /** The original action requested by the tool. */
  readonly action: Action
  /** Final disposition at the last observable host boundary. */
  readonly status: ActionHandoffStatus
  /** Last observable host boundary reached (`"none"` when uncarried, unconfirmed, or failed). */
  readonly boundary: HandoffBoundary
  /** Diagnostic reason when uncarried, unconfirmed, or failed. */
  readonly reason?: string
  /** True when the host boundary truncated this action's text. */
  readonly truncated?: boolean
  /** Exact outcomes of replacement actions returned by `Tool.report()`, when the original was uncarried. */
  readonly replacements?: readonly ReplacementActionOutcome[]
}

/**
 * Per-tool handoff outcome for a single dispatched event.
 *
 * Scoped strictly to one originating tool so tools cannot see each other's actions and the
 * adapter stays generic with no parsing of tool-specific identifiers or prompt text.
 */
export interface ToolHandoffOutcome {
  /** The `id` of the originating tool. */
  readonly tool: string
  /** The agentic IDE that handled this event. */
  readonly ide: AgenticIde
  /** The canonical event that was dispatched. */
  readonly event: Event
  /** One entry per original action returned by `tool.handle()`, in original index order. */
  readonly actions: readonly ActionHandoffOutcome[]
}

/** Payload passed to `DispatchOptions.commitAnswer` / `HookRunInput.commitAnswer`. */
export interface HookAnswerCommit {
  readonly event: Event
  readonly answer: unknown
  readonly stdout: string
}

/** Serialize an adapter answer into the exact CLI hook stdout string (`""` when absent). */
export function formatHookStdout(answer: unknown): string {
  if (answer === undefined || answer === null) return ""
  if (typeof answer === "string") return answer
  return JSON.stringify(answer)
}

/**
 * Extract safe, non-sensitive error metadata for structured logs.
 *
 * Never includes free-form `error.message`, prompt text, or action payloads so reporting
 * failures cannot leak sensitive prompt content into shared log archives.
 */
export function safeErrorLogFields(error: unknown): Record<string, string> {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return {
      error_name: error.name || "Error",
      ...(typeof code === "string" && code.length > 0 ? { error_code: code } : {}),
    }
  }
  return { error_name: typeof error === "object" && error !== null ? "ObjectError" : typeof error }
}

/** Safe short reason tag for in-memory `ActionHandoffOutcome.reason` on unexpected carry failures. */
export function formatCarryFailureReason(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    const base = error.name || "Error"
    return typeof code === "string" && code.length > 0 ? `${base} (${code})` : base
  }
  return "carry threw an unknown error"
}

/**
 * Transform every `"hook-answer"` leaf outcome (including nested replacements) after a host
 * commit step either confirms a stronger boundary or fails / produces empty output.
 */
export function transformHookAnswerOutcomes(
  outcomes: readonly ToolHandoffOutcome[],
  transform: (leaf: CarriedActionOutcome) => CarriedActionOutcome,
): readonly ToolHandoffOutcome[] {
  return outcomes.map((toolOutcome) => ({
    ...toolOutcome,
    actions: toolOutcome.actions.map((entry) => {
      if (entry.replacements && entry.replacements.length > 0) {
        const replacements = entry.replacements.map((rep) => {
          if (rep.status !== "emitted" || rep.boundary !== "hook-answer") return rep
          const next = transform({
            status: rep.status,
            boundary: rep.boundary,
            ...(rep.reason === undefined ? {} : { reason: rep.reason }),
            ...(rep.truncated === undefined ? {} : { truncated: rep.truncated }),
          })
          return {
            action: rep.action,
            status: next.status,
            boundary: next.boundary,
            ...(next.reason === undefined ? {} : { reason: next.reason }),
            ...(next.truncated === undefined ? {} : { truncated: next.truncated }),
          }
        })
        const emittedReplacement = replacements.find((rep) => rep.status === "emitted")
        const failedReplacement = replacements.find((rep) => rep.status === "failed")
        return {
          ...entry,
          status: emittedReplacement ? "replaced" : failedReplacement ? "failed" : "uncarried",
          boundary: emittedReplacement ? emittedReplacement.boundary : "none",
          replacements,
        }
      }
      if (entry.status !== "emitted" || entry.boundary !== "hook-answer") return entry
      const next = transform({
        status: entry.status,
        boundary: entry.boundary,
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        ...(entry.truncated === undefined ? {} : { truncated: entry.truncated }),
      })
      return {
        index: entry.index,
        action: entry.action,
        status: next.status,
        boundary: next.boundary,
        ...(next.reason === undefined ? {} : { reason: next.reason }),
        ...(next.truncated === undefined ? {} : { truncated: next.truncated }),
      }
    }),
  }))
}

/**
 * Notify every originating tool that implements `onHandoff`, isolating errors per tool.
 *
 * A failure inside one tool's `onHandoff` callback logs safe metadata only (no prompt or action
 * text), never suppresses notifications to other tools, and never changes the guard decision.
 */
export async function notifyToolHandoffs(
  toolsById: ReadonlyMap<string, { readonly id: string; onHandoff?: (outcome: ToolHandoffOutcome) => Promise<void> | void }>,
  outcomes: readonly ToolHandoffOutcome[],
  logger: Logger,
): Promise<void> {
  for (const outcome of outcomes) {
    const tool = toolsById.get(outcome.tool)
    if (!tool?.onHandoff) continue
    try {
      await tool.onHandoff(outcome)
    } catch (error) {
      logger.warn("tool handoff outcome callback failed", {
        ide: outcome.ide,
        tool: outcome.tool,
        event_kind: outcome.event.kind,
        action_count: outcome.actions.length,
        ...safeErrorLogFields(error),
      })
    }
  }
}
