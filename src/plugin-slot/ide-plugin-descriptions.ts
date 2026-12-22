/**
 * The description of the plugin in every agentic IDE, and the lookups over them.
 *
 * The installer, the status and the callers work through the descriptions and know no IDE by name.
 * An IDE that joins AGENTIC_IDES without a description fails the typecheck.
 */
import { existsSync } from "node:fs"
import { AGENTIC_IDES, type AgenticIde } from "../events.js"
import { ANTIGRAVITY_PLUGIN } from "./antigravity-plugin.js"
import { CLAUDE_CODE_PLUGIN } from "./claude-code-plugin.js"
import { CODEX_PLUGIN } from "./codex-plugin.js"
import type { IdePluginDescription } from "./ide-plugin-description.js"
import { OPENCODE_PLUGIN } from "./opencode-plugin.js"
import type { IdePluginSlot } from "./slot-layout.js"

/** The description of every agentic IDE. */
export const IDE_PLUGIN_DESCRIPTIONS: Readonly<Record<AgenticIde, IdePluginDescription>> = {
  opencode: OPENCODE_PLUGIN,
  "claude-code": CLAUDE_CODE_PLUGIN,
  antigravity: ANTIGRAVITY_PLUGIN,
  codex: CODEX_PLUGIN,
}

/** The folder an IDE loads the plugins of the user from. */
export function pluginAreaDir(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  return IDE_PLUGIN_DESCRIPTIONS[ide].pluginArea(env)
}

/** The path of the slot of an IDE. */
export function pluginSlotRoot(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  return IDE_PLUGIN_DESCRIPTIONS[ide].slotRoot(env)
}

/**
 * The slot of an agentic IDE: the files the installer writes into it.
 *
 * The build of the interface is named by its path, so the slot works the same in a checkout and
 * in an installation from npm.
 */
export function idePluginSlot(
  ide: AgenticIde,
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): IdePluginSlot {
  const { slotRoot, listSlotFiles } = IDE_PLUGIN_DESCRIPTIONS[ide]
  return { ide, root: slotRoot(env), files: listSlotFiles(modulePath, env) }
}

/**
 * The IDEs that are installed on the machine.
 *
 * An IDE that is not installed needs no slot, so only an IDE that left its trace is listed.
 */
export function detectInstalledIdes(env: NodeJS.ProcessEnv = process.env): AgenticIde[] {
  return AGENTIC_IDES.filter((ide) => IDE_PLUGIN_DESCRIPTIONS[ide].listEvidencePaths(env).some((path) => existsSync(path)))
}
