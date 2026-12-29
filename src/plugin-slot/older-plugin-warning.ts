/**
 * The warning when an older ide-adapter replaces the plugin of a newer one (SRQ-AIA-023).
 *
 * Several tools install the same plugin, each with the ide-adapter it brought along, and the last
 * one wins. The version field of the plugin is the same in every build, so the version comes from
 * the package folder of the build that the files of the plugin name. Whatever cannot be read gives
 * no warning, because the installation never depends on it.
 */
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import type { AgenticIde } from "../events.js"
import type { SlotFile } from "./slot-layout.js"

const PACKAGE_NAME = "@cmoniq/cmoniq-ide-adapter"

/** The address of the build, as the hook script and the plugin file of OpenCode import it. */
const BUILD_ADDRESS = /"(file:\/\/[^"\n]+\/index\.js)"/

/** One ide-adapter on the disk. */
export interface AdapterPackage {
  readonly version: string
  readonly folder: string
}

/** The package that a build belongs to; `null` when it is gone or is no ide-adapter. */
export function readAdapterPackage(modulePath: string): AdapterPackage | null {
  for (let folder = dirname(modulePath); folder !== dirname(folder); folder = dirname(folder)) {
    try {
      const { name, version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { name?: unknown; version?: unknown }
      if (name === PACKAGE_NAME && typeof version === "string") return { version, folder }
    } catch {
      // No readable package here: the package is further up, or nowhere.
    }
  }
  return null
}

/** The package that the plugin on the disk runs now; `null` without a plugin or without its package. */
export function readInstalledAdapterPackage(slotFiles: readonly SlotFile[]): AdapterPackage | null {
  for (const { path } of slotFiles) {
    try {
      const address = BUILD_ADDRESS.exec(readFileSync(path, "utf8"))?.[1]
      if (address) return readAdapterPackage(fileURLToPath(address))
    } catch {
      // The file is not there, or its address is no path.
    }
  }
  return null
}

/** Whether a version is older than another one; `false` when one of them is no version. */
function isOlderVersion(version: string, other: string): boolean {
  const parse = (text: string) => /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(text)
  const [left, right] = [parse(version), parse(other)]
  if (!left || !right) return false
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part])
    if (difference !== 0) return difference < 0
  }
  return left[4] !== undefined && right[4] === undefined
}

/** The warning for one IDE, or `null` when the plugin was not replaced by an older one. */
export function describeOlderPlugin(ide: AgenticIde, replaced: AdapterPackage | null, installed: AdapterPackage | null): string | null {
  if (!replaced || !installed || !isOlderVersion(installed.version, replaced.version)) return null
  return [
    `WARNING: The shared Cmoniq plugin of ${ide} went back from ide-adapter ${replaced.version} to ${installed.version}.`,
    `  The newer version is in: ${replaced.folder}`,
    "  To use it again, run the update command of the tool in that folder.",
  ].join("\n")
}
