/**
 * Where the plugin slot of an agentic IDE lives.
 *
 * A slot is the place the installer owns in the folder an IDE loads plugins from: the installer writes
 * there and nowhere else, so the settings of the IDE (`opencode.json`, `~/.claude/settings.json`)
 * are never touched. Every file of the IDE outside of the slot is read-only for the installer.
 *
 * The layout of a slot differs per IDE, because the IDEs load their plugins in different ways:
 * OpenCode discovers one file per plugin in the `plugins` folder of its configuration, Claude
 * Code and Antigravity take a folder with a manifest and the hooks of the plugin in it.
 *
 * Claude Code loads a plugin folder of the user from `~/.claude/skills/<name>`. The folder
 * `~/.claude/plugins` holds its own records and caches and is never scanned for plugins
 * (code.claude.com/docs/en/plugins/loading). When the plugin is installed from a marketplace as
 * well, Claude Code loads that copy and leaves the slot out, so the hooks run once.
 */
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir as homeOf, xdgConfigHome } from "@cmoniq/cmoniq-config"
import { AGENTIC_IDES, type AgenticIde } from "../events.js"

/** The name of the plugin of the interface: every IDE shows the plugin under this name. */
export const PLUGIN_NAME = "cmoniq-ide-adapter"

/** The name of the marketplace of Codex that carries the plugin: the vendor is the scope. */
export const MARKETPLACE_NAME = "cmoniq"

/** The plugin reference Codex accepts in `codex plugin add` and `[hooks.state]` keys. */
export const CODEX_PLUGIN_REF = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`

/** The relative folder of the plugin inside the Codex marketplace slot. */
export const CODEX_PLUGIN_DIR = join("plugins", PLUGIN_NAME)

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

/** The configuration folder of OpenCode. */
export function opencodeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.OPENCODE_CONFIG_DIR?.trim()
  if (explicit) return explicit
  return join(xdgConfigHome(env), "opencode")
}

/** The folder an IDE loads the plugins of the user from. */
export function pluginAreaDir(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  switch (ide) {
    case "opencode":
      return join(opencodeConfigDir(env), "plugins")
    case "claude-code":
      return join(homeDir(env), ".claude", "skills")
    case "antigravity":
      return join(homeDir(env), ".gemini", "config", "plugins")
    case "codex":
      // Codex keeps its plugin cache here too (`cache/`); the slot is a folder of its own beside it.
      return join(homeDir(env), ".codex", "plugins")
  }
}

/** The folder Claude Code keeps the records, the caches and the marketplaces of its plugins in. */
export function claudeCodeRecordsDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".claude", "plugins")
}

/**
 * The paths that prove an IDE is on the machine; one of them is enough.
 *
 * It is the folder of the plugins, with two exceptions. For Claude Code a tool that installs a
 * skill creates the folder of the skills by itself, while only Claude Code creates the folder of
 * its records. Codex creates the folder of the plugins with the first plugin, but the id of the
 * installation with the first run and the login file with the login.
 */
function ideEvidencePaths(ide: AgenticIde, env: NodeJS.ProcessEnv): readonly string[] {
  if (ide === "claude-code") return [claudeCodeRecordsDir(env)]
  if (ide !== "codex") return [pluginAreaDir(ide, env)]
  const codexHome = dirname(codexConfigPath(env))
  return [pluginAreaDir(ide, env), join(codexHome, "installation_id"), join(codexHome, "auth.json")]
}

/** The path of the slot of an IDE: the file for OpenCode, the folder for the other IDEs. */
export function pluginSlotRoot(ide: AgenticIde, env: NodeJS.ProcessEnv = process.env): string {
  if (ide === "opencode") return join(pluginAreaDir(ide, env), `${PLUGIN_NAME}.js`)
  // The slot of Codex is the marketplace of the plugin: the folder carries the scope.
  if (ide === "codex") return join(pluginAreaDir(ide, env), MARKETPLACE_NAME)
  return join(pluginAreaDir(ide, env), PLUGIN_NAME)
}

/** The path of the Codex configuration file (`~/.codex/config.toml`), read-only for the adapter. */
export function codexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(homeDir(env), ".codex", "config.toml")
}

/**
 * The IDEs that are installed on the machine.
 *
 * An IDE that is not installed needs no slot, so only an IDE that left its trace is listed.
 */
export function detectInstalledIdes(env: NodeJS.ProcessEnv = process.env): AgenticIde[] {
  return AGENTIC_IDES.filter((ide) => ideEvidencePaths(ide, env).some((path) => existsSync(path)))
}
