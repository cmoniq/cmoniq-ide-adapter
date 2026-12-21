#!/usr/bin/env node
/**
 * Compile TypeScript into a staging directory inside `dist/` and swap every emitted file into
 * `dist/src` and `dist/test` with kernel-atomic `rename(2)` calls before pruning stale outputs.
 *
 * Unlike `rm -rf dist/src && tsc`, live IDE hooks and sibling CLIs importing
 * `@cmoniq/cmoniq-ide-adapter/dist/src/index.js` never encounter `ERR_MODULE_NOT_FOUND` or
 * half-written files during a rebuild, and a failed compile leaves the existing `dist/src`
 * untouched.
 *
 * Usage: `node scripts/build_atomic.mjs [--root <package-dir>]`
 */

import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

/** Top-level `dist/` subdirectories compiled by `tsc` and synced atomically. */
const SYNC_SUBDIRS = ["src", "test"]

/** Files stamped by `wotter` inside live output directories that pruning must preserve. */
const PRESERVED_LIVE_FILES = new Set(["build-identity.json"])

/** Relative paths under `dist/` that must be executable before they are swapped into place. */
const EXECUTABLE_OUTPUTS = ["src/cli.js"]

/** Collect every regular file path under `dir` as paths relative to `dir`. */
function collectRelativeFiles(dir, baseDir = dir) {
  if (!existsSync(dir)) return []
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectRelativeFiles(full, baseDir))
    } else {
      files.push(relative(baseDir, full))
    }
  }
  return files
}

/** Remove empty subdirectories under `dir` bottom-up without removing `dir` itself. */
function pruneEmptyDirectories(dir, isRoot = true) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    pruneEmptyDirectories(join(dir, entry.name), false)
  }
  if (!isRoot && readdirSync(dir).length === 0) {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Atomically replace every file in `liveDir` from `stagedDir` using same-filesystem `renameSync`,
 * then delete only files absent from the new build (preserving `preservedFiles`).
 */
export function syncTreeAtomically(stagedDir, liveDir, preservedFiles = PRESERVED_LIVE_FILES) {
  if (!existsSync(stagedDir)) return
  mkdirSync(liveDir, { recursive: true })
  const stagedFiles = collectRelativeFiles(stagedDir)
  const stagedSet = new Set(stagedFiles)

  for (const rel of stagedFiles) {
    const dest = join(liveDir, rel)
    mkdirSync(dirname(dest), { recursive: true })
    renameSync(join(stagedDir, rel), dest)
  }

  for (const rel of collectRelativeFiles(liveDir)) {
    if (stagedSet.has(rel)) continue
    if (preservedFiles.has(rel)) continue
    try {
      rmSync(join(liveDir, rel), { force: true })
    } catch {
      // Ignore concurrent removal if another build pruned the same stale file.
    }
  }
  pruneEmptyDirectories(liveDir, true)
}

/** Locate the local `tsc` executable in the package, workspace root, or PATH. */
function resolveTscBinary(packageRoot) {
  const candidates = [
    join(packageRoot, "node_modules", ".bin", "tsc"),
    join(packageRoot, "..", "..", "node_modules", ".bin", "tsc"),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return "tsc"
}

/** Parse `--root <dir>` CLI arguments, refusing unknown flags loudly. */
function parseArgs(argv, defaultRoot) {
  let packageRoot = defaultRoot
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === "--root") {
      if (i + 1 >= argv.length) {
        throw new Error('REFUSED: --root requires a directory path.\nThe way out: node scripts/build_atomic.mjs --root <dir>')
      }
      packageRoot = resolve(argv[++i])
      continue
    }
    throw new Error(`REFUSED: unknown argument "${arg}".\nThe way out: node scripts/build_atomic.mjs [--root <dir>]`)
  }
  return { packageRoot }
}

/** Compile `packageRoot` into a private staging directory under `dist/` and swap atomically. */
export function buildAtomic(packageRoot) {
  const distDir = join(packageRoot, "dist")
  mkdirSync(distDir, { recursive: true })
  const stageDir = join(distDir, `.stage-${process.pid}-${Date.now()}`)
  const tscBin = resolveTscBinary(packageRoot)
  const tsconfigPath = join(packageRoot, "tsconfig.json")

  try {
    const compile = spawnSync(tscBin, ["--project", tsconfigPath, "--outDir", stageDir], {
      cwd: packageRoot,
      stdio: "inherit",
    })
    if (compile.error) {
      throw new Error(`build_atomic: failed to launch ${tscBin}: ${compile.error.message}`)
    }
    if (compile.status !== 0) {
      return compile.status ?? 1
    }

    for (const rel of EXECUTABLE_OUTPUTS) {
      const stagedFile = join(stageDir, rel)
      if (existsSync(stagedFile) && statSync(stagedFile).isFile()) {
        chmodSync(stagedFile, 0o755)
      }
    }

    for (const subDir of SYNC_SUBDIRS) {
      syncTreeAtomically(join(stageDir, subDir), join(distDir, subDir))
    }
    return 0
  } finally {
    rmSync(stageDir, { recursive: true, force: true })
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  try {
    const { packageRoot } = parseArgs(process.argv.slice(2), defaultRoot)
    process.exit(buildAtomic(packageRoot))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(2)
  }
}
