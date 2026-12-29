/**
 * The registration of the plugin in Codex.
 *
 * Codex loads no plugin from a folder alone. The slot is a marketplace that has to be added, the
 * plugin has to be installed from it, and the developer has to trust its hooks once. The first two
 * steps are commands of Codex; the third is a decision of the developer, so it is only named.
 *
 * NOTE: the adapter never writes `~/.codex/config.toml` itself. It asks Codex to register the
 * plugin, and Codex writes its own configuration.
 */
import { existsSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import {
  CODEX_PLUGIN_DIR,
  CODEX_PLUGIN_REF,
  codexConfigPath,
  codexPluginArea,
  codexSlotRoot,
  listCodexSlotFiles,
} from "./codex-slot-files.js"
import { PLUGIN_SLOT_VERSION } from "./slot-content.js"
import { MARKETPLACE_NAME, PLUGIN_NAME, type SlotFile } from "./slot-layout.js"

/** What the developer does once, so that Codex runs the hooks of the plugin. */
export const CODEX_TRUST_STEP = `start codex, type /hooks and trust the hooks of ${PLUGIN_NAME}`

/**
 * What the developer does so that a conversation that already runs uses the hooks.
 *
 * Codex skips hooks that nobody trusted, and its docs do not say that a running conversation loads
 * new ones. A restart into the same conversation works in both cases.
 */
export const CODEX_ACTIVATION_STEP = `quit codex, start it again with "codex resume --last", type /hooks and trust the hooks of ${PLUGIN_NAME}`

/** What the developer is told when the hooks changed after the developer had trusted them. */
export const CODEX_TRUST_EXPIRED =
  "Codex hook trust in config.toml is stale - re-trust in ChatGPT app (Settings > Hooks) and Codex CLI (/hooks)"

/** The commands that register the plugin in Codex, in their order. Both may be repeated. */
export function codexRegistrationCommands(env: NodeJS.ProcessEnv = process.env): readonly (readonly string[])[] {
  return [
    ["codex", "plugin", "marketplace", "add", codexSlotRoot(env)],
    ["codex", "plugin", "add", CODEX_PLUGIN_REF],
  ]
}

/** The lines of every section of the configuration of Codex whose header the check accepts. */
function configLines(configPath: string, isWanted: (header: string) => boolean): string[] {
  const lines: string[] = []
  let wanted = false
  for (const rawLine of readFileSync(configPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.startsWith("[")) wanted = isWanted(line)
    else if (wanted) lines.push(line)
  }
  return lines
}

/** Whether the configuration of Codex names the plugin and has it switched on. */
export function isCodexPluginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const configPath = codexConfigPath(env)
  if (!existsSync(configPath)) return false
  return configLines(configPath, (header) => header === `[plugins."${CODEX_PLUGIN_REF}"]`)
    .some((line) => /^enabled\s*=\s*true\b/.test(line))
}

/**
 * Read unique `trusted_content_hash` values recorded in `~/.codex/config.toml` for a plugin.
 *
 * Returns `null` when `config.toml` does not exist so callers can tell an absent Codex config
 * apart from one that has no trust entries for the plugin yet.
 */
export function readCodexPluginTrustHashes(configPath: string, pluginRef: string): string[] | null {
  if (!existsSync(configPath)) return null
  const sectionPrefix = `[hooks.state."${pluginRef}:`
  const hashes = configLines(configPath, (header) => header.startsWith(sectionPrefix) && header.endsWith('"]'))
    .map((line) => /^trusted_content_hash\s*=\s*"([^"]+)"/.exec(line)?.[1])
    .filter((hash) => hash !== undefined)
  return [...new Set(hashes)].sort()
}

/** Whether Codex has the plugin switched on and runs this version of it: its copy is the slot. */
export function isCodexPluginRegistered(modulePath: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const isCurrent = (file: SlotFile) => existsSync(file.path) && readFileSync(file.path, "utf8") === file.content
  return isCodexPluginEnabled(env) && codexCachedPluginFiles(modulePath, env).every(isCurrent)
}

/**
 * The cached copies of the Codex plugin files that Codex actually executes.
 *
 * Codex copies the plugin from the marketplace slot into
 * `plugins/cache/<marketplace>/<plugin>/<version>/` on `codex plugin add` and runs that copy,
 * not the marketplace source.
 */
export function codexCachedPluginFiles(
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly SlotFile[] {
  const cacheRoot = join(
    codexPluginArea(env),
    "cache",
    MARKETPLACE_NAME,
    PLUGIN_NAME,
    PLUGIN_SLOT_VERSION,
  )
  const pluginPrefix = `${join(codexSlotRoot(env), CODEX_PLUGIN_DIR)}${sep}`
  return listCodexSlotFiles(modulePath, env)
    .filter((file) => file.path.startsWith(pluginPrefix))
    .map((file) => ({
      path: join(cacheRoot, file.path.slice(pluginPrefix.length)),
      content: file.content,
    }))
}
