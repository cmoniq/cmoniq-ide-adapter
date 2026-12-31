import { isCmoniqToolEnabledForIde } from "@cmoniq/cmoniq-config"
import type { Action } from "./actions.js"
import type { Adapter, CarryContext } from "./adapter.js"
import type { Event } from "./events.js"
import {
  formatCarryFailureReason,
  formatHookStdout,
  notifyToolHandoffs,
  safeErrorLogFields,
  transformHookAnswerOutcomes,
  type ActionHandoffOutcome,
  type CarriedActionOutcome,
  type HandoffBoundary,
  type HookAnswerCommit,
  type ReplacementActionOutcome,
  type ToolHandoffOutcome,
} from "./handoff.js"
import type { Logger } from "./logging.js"
import { isRuntimeToggleEnabled, readCachedCmoniqToolsRegistry } from "./runtime-toggles.js"
import { orderTools, type Tool, type ToolEventContext } from "./tool.js"

/** An action the agentic IDE cannot carry, with the tool that asked for it. */
export interface UncarriedAction {
  /** The action the agentic IDE cannot carry. */
  readonly action: Action
  /** The id of the tool that asked for it. */
  readonly tool: string
  /** Why the agentic IDE cannot carry it. */
  readonly reason: string
}

/** Optional host boundary controls for `dispatchEvent`. */
export interface DispatchOptions {
  /**
   * Optional host commit step executed at the last observable host boundary (for example writing
   * CLI stdout or mutating OpenCode's `input.result` / `compaction.system`) before tools receive
   * their `onHandoff` callbacks. Returning a `HandoffBoundary` upgrades `"hook-answer"` outcomes
   * to that boundary; throwing marks `"hook-answer"` outcomes `"failed"` before notifying tools
   * and re-throwing.
   */
  readonly commitAnswer?: (commit: HookAnswerCommit) => HandoffBoundary | void | Promise<HandoffBoundary | void>
  /** Texts of earlier tool calls that come before the texts of this event (SRQ-AIA-027). */
  readonly heldTexts?: readonly string[]
}

/** What the dispatcher did with one event. */
export interface DispatchResult {
  /** The answer the agentic IDE takes. */
  readonly answer: unknown
  /** The number of actions the agentic IDE carried out. */
  readonly carried: number
  /** The actions the agentic IDE cannot carry. */
  readonly uncarried: readonly UncarriedAction[]
  /** How many uncarried actions were replaced by carried actions from the tool's `report()` callback. */
  readonly replaced: number
  /** Per-tool handoff outcomes at the last observable host boundary, in tool dispatch order. */
  readonly outcomes: readonly ToolHandoffOutcome[]
}

interface ReplacementPlan {
  readonly action: Action
  readonly carryIndex?: number
  readonly uncarriedReason?: string
}

interface ActionPlan {
  readonly index: number
  readonly action: Action
  readonly carryIndex?: number
  readonly uncarriedReason?: string
  readonly reportFailureReason?: string
  readonly replacements: ReplacementPlan[]
}

interface ToolPlan {
  readonly tool: Tool
  readonly actions: ActionPlan[]
}

/**
 * Hand one event to the tools and carry the actions they want into the answer of the
 * agentic IDE.
 *
 * Every tool receives the capabilities of the agentic IDE at this event, so the tool asks
 * only for what the agentic IDE carries (SRQ-AIA-003).
 *
 * An action the agentic IDE cannot carry is never faked: the tool that asked for it is told
 * the name of the action and the name of the agentic IDE (SRQ-AIA-003), and it may answer with
 * the actions it wants instead. After reaching the last observable host boundary, each
 * originating tool that implements `onHandoff` receives the exact disposition of its actions.
 */
export async function dispatchEvent(
  event: Event,
  tools: readonly Tool[],
  adapter: Adapter,
  context: CarryContext,
  logger: Logger,
  env: NodeJS.ProcessEnv = process.env,
  options: DispatchOptions = {},
): Promise<DispatchResult> {
  if (!isRuntimeToggleEnabled({ ide: adapter.ide, env, logger })) {
    return { answer: undefined, carried: 0, uncarried: [], replaced: 0, outcomes: [] }
  }
  const registry = readCachedCmoniqToolsRegistry(env, logger)
  const toolContext: ToolEventContext = {
    canSay: adapter.cannotCarry({ kind: "say", text: "" }, event) === undefined,
    supportsContextMarks: adapter.supportsContextMarks !== false,
    reportsHandoff: true,
  }

  const toolPlans: ToolPlan[] = []
  const toolsById = new Map<string, Tool>()
  const carryList: Action[] = (options.heldTexts ?? []).map((text) => ({ kind: "say", text }))
  const uncarriedRecords: { tool: Tool; plan: ActionPlan; reason: string }[] = []

  for (const tool of orderTools(tools)) {
    // An observation is written down by the tools that observe; it never reaches the tools
    // that act on a session (SRQ-AIA-008).
    if (event.kind === "observation" && !tool.observational) continue
    const toolKey = tool.registryTool ?? tool.id
    if (!isCmoniqToolEnabledForIde(registry, { ide: adapter.ide, tool: toolKey, env })) continue

    const requested = await tool.handle(event, toolContext)
    if (requested.length === 0) continue

    toolsById.set(tool.id, tool)
    const actions: ActionPlan[] = []
    for (let i = 0; i < requested.length; i += 1) {
      const action = requested[i]!
      const reason = adapter.cannotCarry(action, event)
      if (reason === undefined) {
        const carryIndex = carryList.length
        carryList.push(action)
        actions.push({ index: i, action, carryIndex, replacements: [] })
      } else {
        const plan: ActionPlan = { index: i, action, uncarriedReason: reason, replacements: [] }
        actions.push(plan)
        uncarriedRecords.push({ tool, plan, reason })
      }
    }
    toolPlans.push({ tool, actions })
  }

  if (toolPlans.length === 0 && carryList.length === 0) {
    return { answer: undefined, carried: 0, uncarried: [], replaced: 0, outcomes: [] }
  }

  for (const entry of uncarriedRecords) {
    if (!entry.tool.report) continue
    let answer: readonly Action[] | void
    try {
      answer = await entry.tool.report({
        action: entry.plan.action,
        ide: adapter.ide,
        reason: entry.reason,
      })
    } catch (error) {
      // Reporting failures must never drop guard decisions or leak prompt/action text into logs.
      logger.warn("tool report callback failed", {
        ide: adapter.ide,
        tool: entry.tool.id,
        action: entry.plan.action.kind,
        ...safeErrorLogFields(error),
      })
      ;(entry.plan as { reportFailureReason?: string }).reportFailureReason = formatCarryFailureReason(error)
      continue
    }
    for (const replacement of answer ?? []) {
      const reason = adapter.cannotCarry(replacement, event)
      if (reason === undefined) {
        const carryIndex = carryList.length
        carryList.push(replacement)
        entry.plan.replacements.push({ action: replacement, carryIndex })
        continue
      }
      logger.warn("the tool answered with an action the agentic IDE cannot carry", {
        ide: adapter.ide,
        action: replacement.kind,
        tool: entry.tool.id,
        reason,
      })
      entry.plan.replacements.push({ action: replacement, uncarriedReason: reason })
    }
  }

  let answer: unknown
  let carryOutcomes: CarriedActionOutcome[] = []
  let refusalError: Error | undefined
  let carryError: unknown

  if (carryList.length > 0) {
    if (adapter.carryWithOutcomes) {
      try {
        const detailed = await adapter.carryWithOutcomes(carryList, context)
        answer = detailed.answer
        carryOutcomes = normalizeCarryOutcomes(detailed.outcomes, carryList.length)
        refusalError = detailed.refusalError
      } catch (error) {
        carryError = error
        const reason = formatCarryFailureReason(error)
        carryOutcomes = carryList.map(() => ({ status: "failed", boundary: "none", reason }))
      }
    } else {
      try {
        answer = await adapter.carry(carryList, context)
        const hasOutput = formatHookStdout(answer).length > 0
        carryOutcomes = carryList.map(() =>
          hasOutput
            ? { status: "emitted", boundary: "hook-answer" }
            : { status: "unconfirmed", boundary: "none", reason: "adapter returned no answer" },
        )
      } catch (error) {
        carryError = error
        const reason = formatCarryFailureReason(error)
        carryOutcomes = carryList.map(() => ({ status: "failed", boundary: "none", reason }))
      }
    }
  }

  let outcomes = buildToolOutcomes(toolPlans, carryOutcomes, adapter.ide, event)

  let commitError: unknown
  if (!refusalError && !carryError) {
    const stdout = formatHookStdout(answer)
    if (stdout.length === 0) {
      outcomes = transformHookAnswerOutcomes(outcomes, (leaf) => ({
        status: "unconfirmed",
        boundary: "none",
        reason: "adapter produced an empty hook answer",
        ...(leaf.truncated === undefined ? {} : { truncated: leaf.truncated }),
      }))
    }
    if (options.commitAnswer) {
      try {
        const boundary = await options.commitAnswer({ event, answer, stdout })
        if (boundary) {
          outcomes = transformHookAnswerOutcomes(outcomes, (leaf) => ({ ...leaf, boundary }))
        }
      } catch (error) {
        commitError = error
        const reason = formatCarryFailureReason(error)
        outcomes = transformHookAnswerOutcomes(outcomes, (leaf) => ({
          status: "failed",
          boundary: "none",
          reason,
          ...(leaf.truncated === undefined ? {} : { truncated: leaf.truncated }),
        }))
      }
    }
  }

  await notifyToolHandoffs(toolsById, outcomes, logger)

  if (refusalError) throw refusalError
  if (carryError !== undefined) throw carryError
  if (commitError !== undefined) throw commitError

  const replaced = outcomes.reduce(
    (sum, toolOutcome) => sum + toolOutcome.actions.filter((item) => item.status === "replaced").length,
    0,
  )

  return {
    answer,
    carried: carryList.length,
    uncarried: uncarriedRecords.map((entry) => ({
      action: entry.plan.action,
      tool: entry.tool.id,
      reason: entry.reason,
    })),
    replaced,
    outcomes,
  }
}

function normalizeCarryOutcomes(
  outcomes: readonly CarriedActionOutcome[],
  expected: number,
): CarriedActionOutcome[] {
  const result = outcomes.slice(0, expected)
  while (result.length < expected) {
    result.push({
      status: "unconfirmed",
      boundary: "none",
      reason: "adapter omitted per-action handoff outcome",
    })
  }
  return result
}

function buildToolOutcomes(
  toolPlans: readonly ToolPlan[],
  carryOutcomes: readonly CarriedActionOutcome[],
  ide: Adapter["ide"],
  event: Event,
): readonly ToolHandoffOutcome[] {
  return toolPlans.map(({ tool, actions }) => ({
    tool: tool.id,
    ide,
    event,
    actions: actions.map((plan): ActionHandoffOutcome => {
      if (plan.carryIndex !== undefined) {
        const leaf = carryOutcomes[plan.carryIndex] ?? {
          status: "unconfirmed",
          boundary: "none",
          reason: "adapter omitted per-action handoff outcome",
        }
        return {
          index: plan.index,
          action: plan.action,
          status: leaf.status,
          boundary: leaf.boundary,
          ...(leaf.reason === undefined ? {} : { reason: leaf.reason }),
          ...(leaf.truncated === undefined ? {} : { truncated: leaf.truncated }),
        }
      }

      const replacements: ReplacementActionOutcome[] = plan.replacements.map((rep) => {
        if (rep.carryIndex !== undefined) {
          const leaf = carryOutcomes[rep.carryIndex] ?? {
            status: "unconfirmed",
            boundary: "none",
            reason: "adapter omitted per-action handoff outcome",
          }
          return {
            action: rep.action,
            status: leaf.status,
            boundary: leaf.boundary,
            ...(leaf.reason === undefined ? {} : { reason: leaf.reason }),
            ...(leaf.truncated === undefined ? {} : { truncated: leaf.truncated }),
          }
        }
        return {
          action: rep.action,
          status: "uncarried",
          boundary: "none",
          ...(rep.uncarriedReason === undefined ? {} : { reason: rep.uncarriedReason }),
        }
      })

      const emittedReplacement = replacements.find((rep) => rep.status === "emitted")
      const failedReplacement = replacements.find((rep) => rep.status === "failed")
      const baseReason = plan.uncarriedReason ?? "action cannot be carried by IDE"
      const reason = plan.reportFailureReason
        ? `${baseReason} (report failed: ${plan.reportFailureReason})`
        : baseReason

      return {
        index: plan.index,
        action: plan.action,
        status: emittedReplacement ? "replaced" : failedReplacement ? "failed" : "uncarried",
        boundary: emittedReplacement ? emittedReplacement.boundary : "none",
        reason,
        ...(replacements.length > 0 ? { replacements } : {}),
      }
    }),
  }))
}
