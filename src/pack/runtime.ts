/**
 * The runtime of a plugin: the packages the plugin loads when it runs outside the checkout.
 *
 * The runtime is replaced, never rewritten in place. The new tree is built in a version
 * folder beside the one in place, and the link that names it is moved onto the new version
 * in one step. A reader that starts while the runtime is repacked therefore reads a runtime
 * that is complete - the version in place or the new one - and never one whose redaction
 * rules are missing; that gap wrote `[REDACTION FAILED]` in place of the lines on 2026-12-09
 * at 22:38:32.
 *
 * The versions live inside the folder they belong to, so a copy of the plugin carries the
 * link and the tree it points at together.
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative } from "node:path"

/** The folder that holds the versions of a packed tree. */
const VERSIONS_FOLDER = "versions"

/**
 * How long a version stays beside the one in place.
 *
 * A reader that loaded a version reads its files over the next moments - the rules of the
 * redaction among them - so a version outlives the swap that replaced it.
 */
const VERSION_GRACE_MS = 60_000

/** What the swap of a packed tree needs. */
interface SwapTreeOptions {
  /** The folder that holds the link the readers follow and the versions beside it. */
  readonly root: string
  /** The name of the link the readers follow (`node_modules` for a runtime). */
  readonly linkName: string
  /** The name of the folder that holds the versions. */
  readonly versionsName?: string
  /** The build of a version: it fills the folder it is given. */
  readonly build: (versionDir: string) => void
}

/**
 * Builds a new version of a tree and moves it into place in one step.
 *
 * The link that names the tree is moved onto the new version with a single rename: a reader
 * that follows the link sees the version that was in place or the new one, never a tree that
 * is half written.
 *
 * Returns the name of the version that is in place.
 */
function swapTree(options: SwapTreeOptions): string {
  const { root, linkName } = options
  const versionsName = options.versionsName ?? VERSIONS_FOLDER
  const versionsDir = join(root, versionsName)
  const version = `${Date.now()}-${process.pid}`
  const versionDir = join(versionsDir, version)

  rmSync(versionDir, { recursive: true, force: true })
  mkdirSync(versionDir, { recursive: true })
  options.build(versionDir)

  const link = join(root, linkName)
  const nextLink = join(root, `${linkName}.next`)
  rmSync(nextLink, { recursive: true, force: true })
  // The link is relative, so a copy of the plugin keeps it working.
  symlinkSync(relative(root, versionDir), nextLink)

  const previous = versionOf(link, versionsName)
  // A tree of an older pack holds a real folder of packages. It is renamed away first - a
  // rename is one step - so that the link can take its place without a reader finding the
  // path missing for more than the time of a rename.
  if (existsSync(link) && !lstatSync(link).isSymbolicLink()) {
    const legacy = join(versionsDir, `legacy-${Date.now()}-${process.pid}`)
    renameSync(link, legacy)
    // The version is young now, so it stays as long as a reader may need its files.
    const now = new Date()
    utimesSync(legacy, now, now)
  }
  renameSync(nextLink, link)

  pruneVersions(versionsDir, [version, previous])
  return version
}

/** A package of the runtime of a plugin. */
export interface PackedPackage {
  /** The name the package carries in the runtime. */
  readonly name: string
  /** The folder with the built files of the package. */
  readonly built: string
  /** The manifest of the package. */
  readonly manifest: string
  /** The rule file of the redaction, when the package has one. */
  readonly rules?: string
}

/** What the packing of a runtime needs. */
export interface PackRuntimeOptions {
  /** The folder of the plugin that holds the runtime. */
  readonly runtimeDir: string
  /** The packages the runtime carries. */
  readonly packages: readonly PackedPackage[]
}

/**
 * Packs the runtime of a plugin.
 *
 * The packages are built in a version folder and the link that names them is moved onto the
 * new version in one step, so a reader that starts during the pack finds a complete runtime.
 */
export function packRuntime(options: PackRuntimeOptions): string {
  const { runtimeDir, packages } = options
  const packedNames = new Set(packages.map((pack) => pack.name))
  return swapTree({
    root: runtimeDir,
    linkName: "node_modules",
    build: (versionDir) => {
      const copiedDependencies = new Set<string>()
      for (const pack of packages) {
        copyPackage(pack, versionDir, packedNames, copiedDependencies)
      }
    },
  })
}

/**
 * Copies a package into the runtime.
 *
 * The package keeps the layout Node resolves it by: its files under `dist/src`, its
 * manifest beside them, and the rule file of the redaction in the root of the package - the
 * path cmon-logging resolves its rule file by.
 */
function copyPackage(
  pack: PackedPackage,
  versionDir: string,
  packedNames: ReadonlySet<string>,
  copiedDependencies: Set<string>,
): void {
  const target = join(versionDir, pack.name)
  cpSync(pack.built, join(target, "dist", "src"), {
    recursive: true,
    // The declarations and source maps serve the developers of the package, not the hook.
    filter: (source) => !source.endsWith(".d.ts") && !source.endsWith(".map"),
  })
  copyDependencies(pack.manifest, versionDir, packedNames, copiedDependencies)
  writeManifest(pack, target)
  if (pack.rules) {
    cpSync(pack.rules, join(target, "redact-rules.tsv"))
    const redactorDir = join(dirname(target), "redactor")
    mkdirSync(redactorDir, { recursive: true })
    cpSync(pack.rules, join(redactorDir, "redact-rules.tsv"))
  }
}

/**
 * Walks ancestor `node_modules` folders to find a hoisted or local dependency.
 */
function resolveDependencyDir(startDir: string, name: string): string | undefined {
  let dir = startDir
  while (true) {
    const candidate = join(dir, "node_modules", name)
    if (existsSync(candidate)) return candidate
    const parent = dirname(dir)
    if (parent === dir) return undefined
    dir = parent
  }
}

/**
 * Copies the dependencies of a package that come from npm or hoisted workspaces.
 *
 * Packages explicitly included in `packRuntime({ packages })` are packed on their own, so
 * only their external or shared dependencies are copied here.
 */
function copyDependencies(
  manifestPath: string,
  versionDir: string,
  packedNames: ReadonlySet<string>,
  copiedDependencies: Set<string>,
): void {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    dependencies?: Record<string, string>
  }
  const packageDir = dirname(manifestPath)
  const nodeModules = join(packageDir, "node_modules")
  for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
    if (String(range).startsWith("file:")) continue
    if (packedNames.has(name) || copiedDependencies.has(name)) continue
    const source = resolveDependencyDir(packageDir, name)
    if (!source) {
      throw new Error(
        `ERROR: the dependency ${name} (${range}) is missing in ${nodeModules}.\n` +
          `  The runtime of the plugin cannot be packed without it.\n` +
          `  To install it: cd ${packageDir} && npm install`,
      )
    }
    copiedDependencies.add(name)
    const realSource = realpathSync(source)
    // The dependency sits beside the packages of the runtime, where Node looks for it.
    // Resolving the real path turns workspace symlinks into self-contained copies.
    cpSync(realSource, join(versionDir, name), {
      recursive: true,
      filter: (entry) => {
        const rel = relative(realSource, entry)
        if (!rel) return true
        const top = rel.split("/")[0]
        if (top === "node_modules" || top === "test" || top === ".specify") return false
        return !entry.endsWith(".d.ts") && !entry.endsWith(".map")
      },
    })
    const depManifest = join(realSource, "package.json")
    if (existsSync(depManifest)) {
      copyDependencies(depManifest, versionDir, packedNames, copiedDependencies)
    }
  }
}

/** Writes the manifest the runtime carries for a package. */
function writeManifest(pack: PackedPackage, target: string): void {
  const manifest = JSON.parse(readFileSync(pack.manifest, "utf8")) as { version?: string }
  writeFileSync(
    join(target, "package.json"),
    `${JSON.stringify(
      {
        name: pack.name,
        version: manifest.version,
        private: true,
        type: "module",
        main: "./dist/src/index.js",
        exports: { ".": { import: "./dist/src/index.js" } },
      },
      null,
      2,
    )}\n`,
  )
}

/** The version a link points at, or undefined when the link names none. */
function versionOf(linkPath: string, versionsName: string): string | undefined {
  try {
    if (!lstatSync(linkPath).isSymbolicLink()) return undefined
  } catch {
    return undefined
  }
  const parts = readlinkSync(linkPath).split("/")
  const index = parts.indexOf(versionsName)
  return index >= 0 ? parts[index + 1] : undefined
}

/**
 * Removes the versions that no reader can reach any more.
 *
 * The version in place and the one before it stay, and every version stays for a moment
 * after the swap that replaced it, so that a reader that loaded it still finds its files.
 */
function pruneVersions(versionsDir: string, keep: readonly (string | undefined)[]): void {
  let versions: string[]
  try {
    versions = readdirSync(versionsDir)
  } catch {
    return
  }
  const kept = new Set(keep.filter((version): version is string => version !== undefined))
  const now = Date.now()
  for (const version of versions) {
    if (kept.has(version)) continue
    const path = join(versionsDir, version)
    try {
      if (now - statSync(path).mtimeMs < VERSION_GRACE_MS) continue
    } catch {
      continue
    }
    rmSync(path, { recursive: true, force: true })
  }
}
