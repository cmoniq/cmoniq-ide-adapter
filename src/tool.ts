import type { Action } from "./actions.js"
import type { AgenticIde, Event } from "./events.js"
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
 * A registered IDE tool: it answers events with the actions it wants carried out.
 *
 * A tool never sees the payload of the agentic IDE - it sees the events, which carry the
 * same fields in every agentic IDE (SRQ-AIA-001).
 */
export interface Tool {
  /** The id of the tool - the name the plugin of the agentic IDE wires it under. */
  readonly id: string
  /**
   * The tool takes the observational events of the agentic IDE - the hooks that are wired
   * for passive inspection only (SRQ-AIA-008). A tool that does not declare it never sees
   * them: an observation is written down, it never acts on a session.
   */
  readonly observational?: boolean
  /**
   * The interface hands the tool the host of the agentic IDE that runs it.
   *
   * A tool that the registry of the machine loads knows no IDE: the interface tells it what the
   * IDE can do - the directory the session works in, the MCP servers the IDE carries.
   */
  attach?(host: ToolHost): void
  /**
   * The actions the tool wants for the event. No action means the tool only observes.
   */
  handle(event: Event): Promise<readonly Action[]> | readonly Action[]
  /**
   * What the interface tells the tool when the agentic IDE cannot carry an action it
   * asked for. The tool may answer with the actions it wants instead - the interface
   * carries them out.
   */
  report?(
    report: ActionReport,
  ): Promise<readonly Action[] | void> | readonly Action[] | void
}
