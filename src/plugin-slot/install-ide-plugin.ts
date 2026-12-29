/**
 * The installer of the plugin slot of an agentic IDE.
 *
 * The installer writes the slot and the copies that belong to it, and lets the IDE register the
 * plugin with its own commands. It never writes the settings of the IDE (`opencode.json`,
 * `~/.claude/settings.json`), so an install of a tool adds a plugin to the IDE and changes no
 * behaviour of the IDE that the developer did not ask for.
 *
 * What each IDE needs is in its description (`ide-plugin-descriptions.ts`); the installer knows no IDE by name.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { AgenticIde } from "../events.js"
import { IDE_PLUGIN_DESCRIPTIONS } from "./ide-plugin-descriptions.js"
import { describeOlderPlugin, readAdapterPackage, readInstalledAdapterPackage } from "./older-plugin-warning.js"
import { runRegistrationCommands } from "./run-registration-commands.js"
import { idePluginSlotStatus, resolveInterfaceModulePath, slotIdes, type IdePluginSlotStatus } from "./slot-status.js"

/** What the installer needs to know. */
export interface InstallIdePluginOptions {
  /** The environment that names the folders of the IDEs. */
  readonly env?: NodeJS.ProcessEnv
  /** The IDEs to install for; the IDEs found on the machine when it is not given. */
  readonly ides?: readonly AgenticIde[]
  /** The build of the interface the slot names; the build of this package when it is not given. */
  readonly modulePath?: string
  /** Whether the installer runs the registration commands of the IDE; `false` for a caller that runs them itself. */
  readonly registerWithIde?: boolean
}

/** What the installer did. */
export interface InstallIdePluginResult {
  /** The state of every slot it touched. */
  readonly slots: readonly IdePluginSlotStatus[]
  /** The files it wrote. */
  readonly written: readonly string[]
  /** Why an IDE did not register the plugin; empty when every IDE did. */
  readonly failures: readonly string[]
}

/**
 * Install the plugin slot of an agentic IDE.
 *
 * The files of the slot are written over the ones that are there: the slot holds one plugin, and
 * a new build of the interface replaces the old one in place. An older build replaces a newer one
 * as well, with a warning on stderr: every tool that installs the plugin shows it without code of its own.
 */
export function installIdePlugin(options: InstallIdePluginOptions = {}): InstallIdePluginResult {
  const env = options.env ?? process.env
  const modulePath = resolveInterfaceModulePath(options.modulePath)
  const written: string[] = []
  const slots: IdePluginSlotStatus[] = []
  const failures: string[] = []

  for (const ide of slotIdes(options.ides, env)) {
    const { listSlotFiles, listExtraCopies, registration } = IDE_PLUGIN_DESCRIPTIONS[ide]
    const slotFiles = listSlotFiles(modulePath, env)
    const replaced = readInstalledAdapterPackage(slotFiles)
    const filesToWrite = [...slotFiles, ...listExtraCopies(modulePath, env)]
    for (const file of filesToWrite) {
      mkdirSync(dirname(file.path), { recursive: true })
      writeFileSync(file.path, file.content, "utf8")
      // The IDE runs the hook script with the Node of the machine.
      if (file.path.endsWith(".mjs")) chmodSync(file.path, 0o755)
      written.push(file.path)
    }
    if (options.registerWithIde !== false) {
      const failure = runRegistrationCommands(registration.listCommands(env), env)
      if (failure) failures.push(failure)
    }
    slots.push(idePluginSlotStatus(ide, modulePath, env))
    const warning = describeOlderPlugin(ide, replaced, readAdapterPackage(modulePath))
    if (warning) process.stderr.write(`${warning}\n`)
  }

  return { slots, written, failures }
}
