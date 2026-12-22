/**
 * The state of a plugin slot: what the installer finds on the machine.
 *
 * The status is what the inspector reports and what the installer leaves behind, so both
 * answer with the same shape and the same names.
 */
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { AgenticIde } from "../events.js"
import { detectInstalledIdes, IDE_PLUGIN_DESCRIPTIONS, idePluginSlot } from "./ide-plugin-descriptions.js"

/** The state of the slot of one agentic IDE. */
export interface IdePluginSlotStatus {
  /** The agentic IDE the slot belongs to. */
  readonly ide: AgenticIde
  /** The path of the slot: the file for OpenCode, the folder for the other IDEs. */
  readonly root: string
  /** Whether every file of the slot is on disk. */
  readonly installed: boolean
  /** The build of the interface the slot names. */
  readonly module: string
  /** Whether that build is on disk. */
  readonly modulePresent: boolean
  /** The files of the slot and whether each of them is there. */
  readonly files: readonly { readonly path: string; readonly present: boolean }[]
  /** What is left to do before the IDE runs the plugin; empty when nothing is. */
  readonly pending: readonly string[]
}

/**
 * The build of the interface the slot names.
 *
 * The slot points at the build of this package: `dist/src/index.js` beside the running module.
 * A caller that keeps the build elsewhere names it.
 */
export function resolveInterfaceModulePath(modulePath?: string): string {
  if (modulePath?.trim()) return modulePath.trim()
  return fileURLToPath(new URL("../index.js", import.meta.url))
}

/** The status of one slot: what is on disk right now. */
export function idePluginSlotStatus(
  ide: AgenticIde,
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): IdePluginSlotStatus {
  const { registration, userSteps } = IDE_PLUGIN_DESCRIPTIONS[ide]
  const slot = idePluginSlot(ide, modulePath, env)
  const files = slot.files.map((file) => ({ path: file.path, present: existsSync(file.path) }))
  return {
    ide,
    root: slot.root,
    installed: files.length > 0 && files.every((file) => file.present),
    module: modulePath,
    modulePresent: existsSync(modulePath),
    files,
    pending: [
      ...(registration.isDone(modulePath, env) ? [] : registration.listCommands(env).map((command) => command.join(" "))),
      ...userSteps.filter((step) => !step.readApprovals(env)?.length).map((step) => step.text),
    ],
  }
}

/**
 * The IDEs the inspector reports on: the ones that were named, else the ones on the machine.
 *
 * An empty list is a list: the caller that names no IDE at all asks for no slot.
 */
export function slotIdes(
  ides: readonly AgenticIde[] | undefined,
  env: NodeJS.ProcessEnv = process.env,
): AgenticIde[] {
  if (ides !== undefined) return [...ides]
  return detectInstalledIdes(env)
}
