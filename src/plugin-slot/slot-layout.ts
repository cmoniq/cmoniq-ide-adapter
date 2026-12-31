/**
 * What the plugin slots of all agentic IDEs share: the names and the shapes.
 *
 * A slot is the place the installer owns in the folder an IDE loads plugins from. The settings of
 * the IDE (`opencode.json`, `~/.claude/settings.json`) are never written. Where the slot of an IDE
 * lies and what it holds is in the module of that IDE; `ide-plugin-descriptions.ts` collects them.
 */
import { join } from "node:path"
import { homeDir as homeOf } from "@cmoniq/cmoniq-config"
import type { AgenticIde } from "../events.js"

/** The name of the plugin of the interface: every IDE shows the plugin under this name. */
export const PLUGIN_NAME = "cmoniq-ide-adapter"

/** The name of the marketplace that carries the plugin: the vendor is the scope. */
export const MARKETPLACE_NAME = "cmoniq"

/** One file of a slot: where it lives and what the installer writes into it. */
export interface SlotFile {
  /** The path of the file on disk. */
  readonly path: string
  /** The content of the file. */
  readonly content: string
}

/** The slot of one agentic IDE: the place the installer owns and the files it writes. */
export interface IdePluginSlot {
  /** The agentic IDE the slot belongs to. */
  readonly ide: AgenticIde
  /** The path of the slot: the file for OpenCode, the folder for the other IDEs. */
  readonly root: string
  /** The files of the slot. */
  readonly files: readonly SlotFile[]
}

/** The home folder of the user. */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return homeOf(env)
}

/** The state folder of the user: the files that outlive one hook call live below it. */
export function stateHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.XDG_STATE_HOME?.trim() || join(homeDir(env), ".local", "state")
}
