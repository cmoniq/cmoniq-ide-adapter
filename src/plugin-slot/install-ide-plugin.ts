/**
 * The installer of the plugin slot of an agentic IDE.
 *
 * The installer writes the files of the slot and nothing else: the settings of the IDE
 * (`opencode.json`, `~/.claude/settings.json`) are never touched, so an install of a tool adds a
 * plugin to the IDE and changes no behaviour of the IDE that the developer did not ask for.
 *
 * Codex loads a plugin only after its own commands registered it, so the installer runs them.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import type { AgenticIde } from "../events.js"
import { antigravityWindowsBridgeFiles } from "./antigravity-windows-bridge.js"
import { registerCodexPlugin } from "./codex-registration.js"
import { idePluginSlot } from "./slot-content.js"
import {
  claudeCodeCachedPluginFiles,
  idePluginSlotStatus,
  resolveInterfaceModulePath,
  slotIdes,
  type IdePluginSlotStatus,
} from "./slot-status.js"

/** What the installer needs to know. */
export interface InstallIdePluginOptions {
  /** The environment that names the folders of the IDEs. */
  readonly env?: NodeJS.ProcessEnv
  /** The IDEs to install for; the IDEs found on the machine when it is not given. */
  readonly ides?: readonly AgenticIde[]
  /** The build of the interface the slot names; the build of this package when it is not given. */
  readonly modulePath?: string
  /** Whether the installer runs the commands of Codex; `false` for a caller that runs them itself. */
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
 * a new build of the interface replaces the old one in place.
 */
export function installIdePlugin(options: InstallIdePluginOptions = {}): InstallIdePluginResult {
  const env = options.env ?? process.env
  const modulePath = resolveInterfaceModulePath(options.modulePath)
  const written: string[] = []
  const slots: IdePluginSlotStatus[] = []
  const failures: string[] = []

  for (const ide of slotIdes(options.ides, env)) {
    const slot = idePluginSlot(ide, modulePath, env)
    const extraFiles =
      ide === "claude-code"
        ? claudeCodeCachedPluginFiles(modulePath, env)
        : ide === "antigravity"
          ? antigravityWindowsBridgeFiles(env)
          : []
    const filesToWrite = [...slot.files, ...extraFiles]
    for (const file of filesToWrite) {
      mkdirSync(dirname(file.path), { recursive: true })
      writeFileSync(file.path, file.content, "utf8")
      // The IDE runs the hook script with the Node of the machine.
      if (file.path.endsWith(".mjs")) chmodSync(file.path, 0o755)
      written.push(file.path)
    }
    if (ide === "codex" && options.registerWithIde !== false) {
      const failure = registerCodexPlugin(env)
      if (failure) failures.push(failure)
    }
    slots.push(idePluginSlotStatus(ide, modulePath, env))
  }

  return { slots, written, failures }
}
