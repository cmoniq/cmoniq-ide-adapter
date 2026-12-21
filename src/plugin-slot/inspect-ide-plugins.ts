/**
 * The inspector of the plugin slot of an agentic IDE.
 *
 * The inspector reads the machine and changes nothing: it answers which IDEs carry the slot,
 * whether every file of the slot is there and whether the build of the interface the slot names
 * is on disk.
 */
import type { AgenticIde } from "../events.js"
import { idePluginSlotStatus, resolveInterfaceModulePath, slotIdes, type IdePluginSlotStatus } from "./slot-status.js"

/** What the inspector needs to know. */
export interface InspectIdePluginsOptions {
  /** The environment that names the folders of the IDEs. */
  readonly env?: NodeJS.ProcessEnv
  /** The IDEs to report on; the IDEs found on the machine when it is not given. */
  readonly ides?: readonly AgenticIde[]
  /** The build of the interface the slot names; the build of this package when it is not given. */
  readonly modulePath?: string
}

/** What the inspector found. */
export interface InspectIdePluginsResult {
  /** The state of every slot it looked at. */
  readonly slots: readonly IdePluginSlotStatus[]
}

/** Inspect the plugin slot of every agentic IDE. */
export function inspectIdePlugins(options: InspectIdePluginsOptions = {}): InspectIdePluginsResult {
  const env = options.env ?? process.env
  const modulePath = resolveInterfaceModulePath(options.modulePath)
  const slots = slotIdes(options.ides, env).map((ide) => idePluginSlotStatus(ide, modulePath, env))
  return { slots }
}
