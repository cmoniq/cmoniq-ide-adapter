import { isCmoniqToolEnabledForIde } from "@cmoniq/cmoniq-config"
import type { Action } from "./actions.js"
import type { Adapter, CarryContext } from "./adapter.js"
import type { Event } from "./events.js"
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
 * the actions it wants instead.
 */
export async function dispatchEvent(
  event: Event,
  tools: readonly Tool[],
  adapter: Adapter,
  context: CarryContext,
  logger: Logger,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DispatchResult> {
  if (!isRuntimeToggleEnabled({ ide: adapter.ide, env, logger })) {
    return { answer: undefined, carried: 0, uncarried: [], replaced: 0 }
  }
  const registry = readCachedCmoniqToolsRegistry(env, logger)
  const toolContext: ToolEventContext = {
    canSay: adapter.cannotCarry({ kind: "say", text: "" }, event) === undefined,
    supportsContextMarks: adapter.supportsContextMarks !== false,
  }
  const asked: { tool: Tool; action: Action }[] = []
  for (const tool of orderTools(tools)) {
    // An observation is written down by the tools that observe; it never reaches the tools
    // that act on a session (SRQ-AIA-008).
    if (event.kind === "observation" && !tool.observational) continue
    const toolKey = tool.registryTool ?? tool.id
    if (!isCmoniqToolEnabledForIde(registry, { ide: adapter.ide, tool: toolKey, env })) continue
    for (const action of await tool.handle(event, toolContext)) asked.push({ tool, action })
  }
  if (asked.length === 0) return { answer: undefined, carried: 0, uncarried: [], replaced: 0 }

  const carried: Action[] = []
  const uncarried: { tool: Tool; action: Action; reason: string }[] = []
  for (const entry of asked) {
    const reason = adapter.cannotCarry(entry.action, event)
    if (reason === undefined) carried.push(entry.action)
    else uncarried.push({ tool: entry.tool, action: entry.action, reason })
  }

  const replacements: Action[] = []
  let replaced = 0
  for (const entry of uncarried) {
    if (!entry.tool.report) continue
    const answer = await entry.tool.report({
      action: entry.action,
      ide: adapter.ide,
      reason: entry.reason,
    })
    let entryReplaced = false
    for (const action of answer ?? []) {
      const reason = adapter.cannotCarry(action, event)
      if (reason === undefined) {
        replacements.push(action)
        entryReplaced = true
        continue
      }
      logger.warn("the tool answered with an action the agentic IDE cannot carry", {
        ide: adapter.ide,
        action: action.kind,
        tool: entry.tool.id,
        reason,
      })
    }
    if (entryReplaced) replaced += 1
  }

  const actions = [...carried, ...replacements]
  return {
    answer: actions.length > 0 ? await adapter.carry(actions, context) : undefined,
    carried: actions.length,
    uncarried: uncarried.map((entry) => ({
      action: entry.action,
      tool: entry.tool.id,
      reason: entry.reason,
    })),
    replaced,
  }
}
