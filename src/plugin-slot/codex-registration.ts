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
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { CODEX_PLUGIN_REF, codexConfigPath, PLUGIN_NAME, pluginSlotRoot } from "./slot-layout.js"

/** The longest time one command of Codex may take. */
const CODEX_COMMAND_TIMEOUT_MS = 60_000

/** How much of the answer of a failed command is passed on. */
const FAILURE_DETAIL_LENGTH = 400

/** What the developer does once, so that Codex runs the hooks of the plugin. */
export const CODEX_TRUST_STEP = `start codex, type /hooks and trust the hooks of ${PLUGIN_NAME}`

/** The commands that register the plugin in Codex, in their order. Both may be repeated. */
export function codexRegistrationCommands(env: NodeJS.ProcessEnv = process.env): readonly (readonly string[])[] {
  return [
    ["codex", "plugin", "marketplace", "add", pluginSlotRoot("codex", env)],
    ["codex", "plugin", "add", CODEX_PLUGIN_REF],
  ]
}

/** Register the plugin in Codex; the reason when Codex did not do it, else undefined. */
export function registerCodexPlugin(env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const [program, ...args] of codexRegistrationCommands(env)) {
    const run = spawnSync(program, args, { env, encoding: "utf8", timeout: CODEX_COMMAND_TIMEOUT_MS })
    if (run.status === 0) continue
    const cause = run.error?.message ?? `exit ${run.status ?? run.signal}`
    const answer = `${run.stderr ?? ""}${run.stdout ?? ""}`.trim().slice(0, FAILURE_DETAIL_LENGTH)
    return `${[program, ...args].join(" ")} failed (${cause})${answer ? `: ${answer}` : ""}`
  }
  return undefined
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
