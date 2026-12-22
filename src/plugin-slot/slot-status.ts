/**
 * The state of a plugin slot: what the installer finds on the machine.
 *
 * The status is what the inspector reports and what the installer leaves behind, so both
 * answer with the same shape and the same names.
 */
import { existsSync, readFileSync } from "node:fs"
import { join, sep } from "node:path"
import { fileURLToPath } from "node:url"
import type { AgenticIde } from "../events.js"
import {
  CODEX_TRUST_STEP,
  codexRegistrationCommands,
  isCodexPluginEnabled,
  readCodexPluginTrustHashes,
} from "./codex-registration.js"
import { idePluginSlot, PLUGIN_SLOT_VERSION } from "./slot-content.js"
import {
  claudeCodeRecordsDir,
  CODEX_PLUGIN_DIR,
  CODEX_PLUGIN_REF,
  codexConfigPath,
  detectInstalledIdes,
  MARKETPLACE_NAME,
  PLUGIN_NAME,
  pluginAreaDir,
  pluginSlotRoot,
  type IdePluginSlot,
  type SlotFile,
} from "./slot-layout.js"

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
  /**
   * What is left to do before the IDE runs the plugin; empty when nothing is.
   *
   * The files alone are enough for every IDE but Codex.
   */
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
  const slot: IdePluginSlot = idePluginSlot(ide, modulePath, env)
  const files = slot.files.map((file) => ({ path: file.path, present: existsSync(file.path) }))
  return {
    ide,
    root: slot.root,
    installed: files.length > 0 && files.every((file) => file.present),
    module: modulePath,
    modulePresent: existsSync(modulePath),
    files,
    pending: ide === "codex" ? pendingCodexSteps(modulePath, env) : [],
  }
}

/** The steps that are left before Codex runs the plugin: its registration, then its trust. */
function pendingCodexSteps(modulePath: string, env: NodeJS.ProcessEnv): string[] {
  const cached = codexCachedPluginFiles(modulePath, env).every((file) => existsSync(file.path))
  const registration =
    cached && isCodexPluginEnabled(env) ? [] : codexRegistrationCommands(env).map((command) => command.join(" "))
  const trusted = (readCodexPluginTrustHashes(codexConfigPath(env), CODEX_PLUGIN_REF) ?? []).length > 0
  return trusted ? registration : [...registration, CODEX_TRUST_STEP]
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
    pluginAreaDir("codex", env),
    "cache",
    MARKETPLACE_NAME,
    PLUGIN_NAME,
    PLUGIN_SLOT_VERSION,
  )
  const pluginPrefix = `${join(pluginSlotRoot("codex", env), CODEX_PLUGIN_DIR)}${sep}`
  return idePluginSlot("codex", modulePath, env).files
    .filter((file) => file.path.startsWith(pluginPrefix))
    .map((file) => ({
      path: join(cacheRoot, file.path.slice(pluginPrefix.length)),
      content: file.content,
    }))
}

/**
 * The cache root(s) Claude Code actually executes for this plugin.
 *
 * When the plugin is enabled via a Claude Code marketplace, Claude Code copies it into
 * `plugins/cache/<marketplace>/<plugin>/<version>/`, records `installPath` in
 * `plugins/installed_plugins.json`, and executes that cached copy instead of the slot folder.
 */
function claudeCodeCacheRoots(env: NodeJS.ProcessEnv): readonly string[] {
  const area = claudeCodeRecordsDir(env)
  const roots = new Set<string>()
  const registryPath = join(area, "installed_plugins.json")
  const pluginKey = `${PLUGIN_NAME}@${MARKETPLACE_NAME}`
  if (existsSync(registryPath)) {
    try {
      const parsed = JSON.parse(readFileSync(registryPath, "utf8")) as {
        plugins?: Record<string, readonly { installPath?: unknown }[]>
      }
      const entries = parsed.plugins?.[pluginKey]
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (typeof entry?.installPath === "string" && entry.installPath.trim()) {
            roots.add(entry.installPath.trim())
          }
        }
      }
    } catch {
      // Unreadable installed_plugins.json: fall through to default cache folder check.
    }
  }
  const defaultCacheRoot = join(area, "cache", MARKETPLACE_NAME, PLUGIN_NAME, PLUGIN_SLOT_VERSION)
  if (roots.size === 0 && existsSync(defaultCacheRoot)) {
    roots.add(defaultCacheRoot)
  }
  return [...roots]
}

/**
 * The cached copies of the Claude Code plugin files that Claude Code actually executes.
 *
 * Returns an empty list when no Claude Code marketplace cache is installed on the machine.
 */
export function claudeCodeCachedPluginFiles(
  modulePath: string,
  env: NodeJS.ProcessEnv = process.env,
): readonly SlotFile[] {
  const roots = claudeCodeCacheRoots(env)
  if (roots.length === 0) return []
  const slotPrefix = `${pluginSlotRoot("claude-code", env)}${sep}`
  const slotFiles = idePluginSlot("claude-code", modulePath, env).files
    .filter((file) => file.path.startsWith(slotPrefix))
  return roots.flatMap((cacheRoot) =>
    slotFiles.map((file) => ({
      path: join(cacheRoot, file.path.slice(slotPrefix.length)),
      content: file.content,
    })),
  )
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
