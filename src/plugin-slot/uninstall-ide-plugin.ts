/**
 * The uninstaller of the plugin slot of an agentic IDE.
 *
 * Deletes only the managed slot files, extra copies, and cached copies declared by each IDE
 * description, then prunes empty owned directories without touching user settings or foreign files.
 */
import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs"
import { basename, dirname, resolve, sep } from "node:path"
import type { AgenticIde } from "../events.js"
import { IDE_PLUGIN_DESCRIPTIONS } from "./ide-plugin-descriptions.js"
import { MARKETPLACE_NAME, PLUGIN_NAME } from "./slot-layout.js"
import { idePluginSlotStatus, resolveInterfaceModulePath, slotIdes, type IdePluginSlotStatus } from "./slot-status.js"

/** What the uninstaller needs to know. */
export interface UninstallIdePluginOptions {
  /** The environment that names the folders of the IDEs. */
  readonly env?: NodeJS.ProcessEnv
  /** The IDEs to uninstall for; the IDEs found on the machine when it is not given. */
  readonly ides?: readonly AgenticIde[]
  /** The build of the interface used to resolve managed slot paths. */
  readonly modulePath?: string
}

/** What the uninstaller did. */
export interface UninstallIdePluginResult {
  /** The state of every slot after removal. */
  readonly slots: readonly IdePluginSlotStatus[]
  /** The managed files that were deleted. */
  readonly removed: readonly string[]
  /** The IDEs where at least one managed file was deleted. */
  readonly removedIdes: readonly AgenticIde[]
}

/** Find the parent boundary outside the owned plugin folder for extra or cached copies. */
function copyStopBoundary(filePath: string): string {
  let cursor = dirname(resolve(filePath))
  for (;;) {
    if (basename(cursor) === PLUGIN_NAME) {
      const parent = dirname(cursor)
      return basename(parent) === MARKETPLACE_NAME ? dirname(parent) : parent
    }
    const parent = dirname(cursor)
    if (parent === cursor) return dirname(resolve(filePath))
    cursor = parent
  }
}

/** Remove empty directories upward from a deleted file without crossing the stop boundary. */
function pruneEmptyParents(filePath: string, stopBoundary: string): void {
  const limit = resolve(stopBoundary)
  let dir = dirname(resolve(filePath))
  while (dir !== limit && dir.startsWith(`${limit}${sep}`)) {
    if (!existsSync(dir)) {
      dir = dirname(dir)
      continue
    }
    if (readdirSync(dir).length > 0) return
    rmdirSync(dir)
    dir = dirname(dir)
  }
}

/** Delete managed files that exist and prune any emptied directories inside their boundary. */
function removeManagedPaths(
  entries: readonly { readonly path: string; readonly stopBoundary: string }[],
  seen: Set<string>,
): string[] {
  const deleted: string[] = []
  for (const entry of entries) {
    const resolved = resolve(entry.path)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    if (!existsSync(resolved)) continue
    rmSync(resolved, { force: true })
    deleted.push(entry.path)
    pruneEmptyParents(resolved, entry.stopBoundary)
  }
  return deleted
}

/** Remove the plugin slot of every requested or detected agentic IDE without altering IDE settings. */
export function uninstallIdePlugin(options: UninstallIdePluginOptions = {}): UninstallIdePluginResult {
  const env = options.env ?? process.env
  const modulePath = resolveInterfaceModulePath(options.modulePath)
  const removed: string[] = []
  const removedIdes: AgenticIde[] = []
  const slots: IdePluginSlotStatus[] = []
  const seen = new Set<string>()

  for (const ide of slotIdes(options.ides, env)) {
    const { pluginArea, listSlotFiles, listExtraCopies, registration } = IDE_PLUGIN_DESCRIPTIONS[ide]
    const areaBoundary = resolve(pluginArea(env))
    const targets = [
      ...listSlotFiles(modulePath, env).map((file) => ({ path: file.path, stopBoundary: areaBoundary })),
      ...listExtraCopies(modulePath, env).map((file) => ({ path: file.path, stopBoundary: copyStopBoundary(file.path) })),
      ...registration
        .listCopies(modulePath, env)
        .map((file) => ({ path: file.path, stopBoundary: copyStopBoundary(file.path) })),
    ]
    const ideRemoved = removeManagedPaths(targets, seen)
    if (ideRemoved.length > 0) {
      removed.push(...ideRemoved)
      removedIdes.push(ide)
    }
    slots.push(idePluginSlotStatus(ide, modulePath, env))
  }

  return { slots, removed, removedIdes }
}
