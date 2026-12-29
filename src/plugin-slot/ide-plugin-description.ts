/**
 * The questions that every agentic IDE answers about its plugin.
 *
 * An IDE that needs nothing says so. The answers are functions, because some of them look at the
 * machine: the caller that needs one answer does not pay for the others.
 */
import type { SlotFile } from "./slot-layout.js"

/** The commands with which an IDE registers the plugin. */
export interface IdePluginRegistration {
  /** The commands in their order; each of them may be repeated. */
  readonly listCommands: (env: NodeJS.ProcessEnv) => readonly (readonly string[])[]
  /** The copies of the slot files that the commands make and the IDE runs. */
  readonly listCopies: (modulePath: string, env: NodeJS.ProcessEnv) => readonly SlotFile[]
  /** Whether the IDE has the plugin registered and runs this version of it. */
  readonly isDone: (modulePath: string, env: NodeJS.ProcessEnv) => boolean
}

/** A step that only the user can do. */
export interface IdePluginUserStep {
  /** What the user does. */
  readonly text: string
  /** What the user is told when the plugin changed after the user had approved it. */
  readonly expiredText: string
  /** What the user approved, as the IDE records it; `null` when the IDE keeps no record yet. */
  readonly readApprovals: (env: NodeJS.ProcessEnv) => readonly string[] | null
}

/** Everything the plugin slot needs to know about one agentic IDE. */
export interface IdePluginDescription {
  /** The folder the IDE loads the plugins of the user from. */
  readonly pluginArea: (env: NodeJS.ProcessEnv) => string
  /** The path of the slot: a folder, or a file for an IDE that loads single files. */
  readonly slotRoot: (env: NodeJS.ProcessEnv) => string
  /** The paths that prove the IDE is on the machine; one of them is enough. */
  readonly listEvidencePaths: (env: NodeJS.ProcessEnv) => readonly string[]
  /** The files to write into the slot. */
  readonly listSlotFiles: (modulePath: string, env: NodeJS.ProcessEnv) => readonly SlotFile[]
  /** The copies outside of the slot that the installer refreshes along with it. */
  readonly listExtraCopies: (modulePath: string, env: NodeJS.ProcessEnv) => readonly SlotFile[]
  /** The commands that register the plugin. */
  readonly registration: IdePluginRegistration
  /** What the user still has to do. */
  readonly userSteps: readonly IdePluginUserStep[]
  /** What the user does so that a session that already runs uses the plugin that was just installed. */
  readonly activationStep: string
}

/** The IDE needs no file outside of the slot. */
export const NO_EXTRA_COPIES = (): readonly SlotFile[] => []

/** The IDE finds the plugin by its files. */
export const NO_REGISTRATION: IdePluginRegistration = {
  listCommands: () => [],
  listCopies: () => [],
  isDone: () => true,
}
