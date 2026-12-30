import type { Action } from "./actions.js"
import type { AgenticIde, Event } from "./events.js"
import type { ToolHandoffOutcome } from "./handoff.js"
import type { ToolHost } from "./host.js"

/**
 * What the interface tells a tool when the agentic IDE of the session cannot carry an
 * action the tool asked for (SRQ-AIA-003).
 */
export interface ActionReport {
  /** The action the agentic IDE cannot carry. */
  readonly action: Action
  /** The agentic IDE that cannot carry it. */
  readonly ide: AgenticIde
  /** Why the agentic IDE cannot carry it. */
  readonly reason: string
}

/**
 * What the interface tells a tool about the agentic IDE of the dispatched event (SRQ-AIA-003).
 *
 * A tool asks for what the agentic IDE carries: the capabilities of the event tell the tool
 * what the agentic IDE takes at this event.
 */
export interface ToolEventContext {
  /** Whether the IDE can carry a `say` action on this event (false e.g. on Antigravity tool hooks). */
  readonly canSay: boolean
  /** Whether the IDE consumes squirrelevant context-section landmark wrappers. */
  readonly supportsContextMarks: boolean
  /** Whether the dispatcher will invoke `Tool.onHandoff` after the last observable host boundary. */
  readonly reportsHandoff?: boolean
}

/**
 * A registered IDE tool: it answers events with the actions it wants carried out.
 *
 * A tool never sees the payload of the agentic IDE - it sees the events, which carry the
 * same fields in every agentic IDE (SRQ-AIA-001).
 */
export interface Tool {
  /** The id of the tool - the name the plugin of the agentic IDE wires it under. */
  readonly id: string
  /** Owning tool key in `cmoniq-tools.json` when loaded from the registry. */
  readonly registryTool?: string
  /**
   * The tool takes the observational events of the agentic IDE - the hooks that are wired
   * for passive inspection only (SRQ-AIA-008). A tool that does not declare it never sees
   * them: an observation is written down, it never acts on a session.
   */
  readonly observational?: boolean
  /**
   * Dispatch priority of the tool across every event (default `0`, lower runs first).
   *
   * State-producing tools keep the default `0`, while instruction-consuming tools that read
   * published session state set a positive order (for example `10`) so they run after
   * producers regardless of key order in `cmoniq-tools.json`. Equal orders keep their
   * original relative order.
   */
  readonly order?: number
  /**
   * The interface hands the tool the host of the agentic IDE that runs it.
   *
   * A tool that the registry of the machine loads knows no IDE: the interface tells it what the
   * IDE can do - the directory the session works in, the MCP servers the IDE carries.
   */
  attach?(host: ToolHost): void
  /**
   * The actions the tool wants for the event. No action means the tool only observes.
   *
   * The interface hands the tool what the agentic IDE of the event can carry, so the tool
   * asks only for what the agentic IDE takes (SRQ-AIA-003). A caller that dispatches a tool
   * outside the dispatcher hands no capabilities.
   */
  handle(event: Event, context?: ToolEventContext): Promise<readonly Action[]> | readonly Action[]
  /**
   * What the interface tells the tool when the agentic IDE cannot carry an action it
   * asked for. The tool may answer with the actions it wants instead - the interface
   * carries them out.
   */
  report?(
    report: ActionReport,
  ): Promise<readonly Action[] | void> | readonly Action[] | void
  /**
   * Optional callback invoked after the adapter reaches the last observable host boundary for
   * this event, reporting the exact handoff disposition of every action this tool requested
   * (including any replacements returned from `report()`).
   *
   * Errors thrown here are caught and logged without prompt or action text, and never alter the
   * host answer or guard decision.
   */
  onHandoff?(outcome: ToolHandoffOutcome): Promise<void> | void
}

/** Default dispatch priority when a tool omits `order` or passes a non-finite number. */
export const DEFAULT_TOOL_ORDER = 0

/** The dispatch priority of a tool: its own order, or the default when it declares none. */
function effectiveToolOrder(tool: Tool): number {
  return typeof tool.order === "number" && Number.isFinite(tool.order)
    ? tool.order
    : DEFAULT_TOOL_ORDER
}

/**
 * Stably sort tools by ascending `order` (default `0`).
 *
 * Equal orders preserve their original array order so tools that do not declare `order`
 * keep their exact existing execution sequence.
 */
export function orderTools(tools: readonly Tool[]): Tool[] {
  return [...tools].sort((a, b) => effectiveToolOrder(a) - effectiveToolOrder(b))
}
