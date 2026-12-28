/**
 * The rotation of the log of the OpenCode server.
 *
 * The log of the server grows with every line the server writes, and those lines do not pass
 * through the events of the interface. The rotation lives here, in the part of the interface
 * that knows OpenCode, so the shared adapter stays free of the housekeeping of one IDE.
 */

import {
  closeSync,
  copyFileSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "../plugin-slot/slot-layout.js"

/** The size the log of the server may reach before it is rotated. */
export const SERVER_LOG_MAX_BYTES = 10 * 1024 * 1024

/** The number of the archives the rotation keeps. */
export const SERVER_LOG_ARCHIVES = 5

/** How often the log of the server is looked at. */
export const SERVER_LOG_CHECK_INTERVAL_MS = 60_000

/** The name every archive of the log of the server carries. */
export const SERVER_LOG_ARCHIVE_PREFIX = "opencode-archive-"

/** The name of the file that holds the lock of the rotation. */
export const SERVER_LOG_LOCK_FILENAME = ".opencode-log-rotation.lock"

// The lock of an instance that died stays behind. A lock that is older than this is stale.
const SERVER_LOG_LOCK_STALE_MS = 2 * 60_000

// The outcome of a rotation of the log of the server. The reason names why there was no
// rotation, so the log of the caller says what the rotation did.
export type ServerLogRotation = {
  rotated: boolean
  reason: "rotated" | "missing" | "below-bound" | "not-append-only" | "locked" | "failed"
  archive?: string
}

/** How the rotation of the log of the server is set up. */
export interface OpenCodeServerLogOptions {
  /** The file the server writes to. The default: the log of the server on this machine. */
  readonly logPath?: string
  /** The size the log may reach before it is rotated. */
  readonly maxBytes?: number
  /** The number of the archives the rotation keeps. */
  readonly keep?: number
  /** How often the log is looked at. */
  readonly intervalMs?: number
  /** Where the rotation says what it did. */
  readonly log?: (line: string) => void
}

/**
 * The log of the OpenCode server, resolved the way the server resolves it: the data
 * directory of the XDG (or ~/.local/share) with "opencode/log" below it. The command
 * `opencode debug paths` prints the same path.
 */
export function serverLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const dataDir = env.XDG_DATA_HOME?.trim() || join(homeDir(env), ".local", "share")
  return join(dataDir, "opencode", "log", "opencode.log")
}

/**
 * Keeps the log of the server bounded.
 *
 * The file is copied into an archive and truncated in place: the server keeps the file it
 * writes to, and the file stays valid because every writer holds it in append mode
 * (O_APPEND). A writer that kept its own offset would write into the gap a truncation
 * leaves, so a file without an appending writer is not touched at all.
 */
export function rotateServerLog(
  logPath: string,
  maxBytes: number,
  keep: number,
  log?: (line: string) => void,
): ServerLogRotation {
  let size: number
  try {
    size = statSync(logPath).size
  } catch {
    return { rotated: false, reason: "missing" }
  }
  if (size < maxBytes) return { rotated: false, reason: "below-bound" }
  if (!isAppendOnly(logPath)) return { rotated: false, reason: "not-append-only" }

  const logDir = dirname(logPath)
  const release = acquireRotationLock(join(logDir, SERVER_LOG_LOCK_FILENAME))
  if (!release) return { rotated: false, reason: "locked" }

  try {
    // Another instance may have rotated the log while this one waited for the lock.
    if (statSync(logPath).size < maxBytes) return { rotated: false, reason: "below-bound" }

    const timestamp = new Date().toISOString().replace(/[:.]/g, "-")
    const archive = join(logDir, `${SERVER_LOG_ARCHIVE_PREFIX}${timestamp}.log`)
    copyFileSync(logPath, archive)
    truncateSync(logPath, 0)
    pruneServerLogArchives(logDir, keep)
    return { rotated: true, reason: "rotated", archive }
  } catch (err) {
    log?.(`[${new Date().toISOString()}] lifecycle-events-logging: the rotation of the log of the server failed: ${err}\n`)
    return { rotated: false, reason: "failed" }
  } finally {
    release()
  }
}

/**
 * Starts the timer that keeps the log of the server bounded.
 *
 * The timer does not hold the process of the server open: the caller stops it when the
 * server stops.
 */
export function startOpenCodeServerLogRotation(options: OpenCodeServerLogOptions = {}): () => void {
  const logPath = options.logPath ?? serverLogPath()
  const maxBytes = options.maxBytes ?? SERVER_LOG_MAX_BYTES
  const keep = options.keep ?? SERVER_LOG_ARCHIVES
  const intervalMs = options.intervalMs ?? SERVER_LOG_CHECK_INTERVAL_MS

  const timer = setInterval(() => {
    const rotation = rotateServerLog(logPath, maxBytes, keep, options.log)
    if (rotation.rotated) {
      options.log?.(
        `[${new Date().toISOString()}] lifecycle-events-logging: the log of the server was rotated: ${rotation.archive}\n`,
      )
    }
  }, intervalMs)
  // The timer must not hold the process open when the server stops.
  const unrefTimer = timer as unknown as { unref?: () => void }
  unrefTimer.unref?.()

  return () => clearInterval(timer)
}

// isAppendOnly - whether a writer of the file holds it in append mode. The check reads the
// flags of the open descriptors of this process (/proc/self/fdinfo): the server and the
// clients open the log with the flag "a", so the flag O_APPEND is set on their descriptor.
function isAppendOnly(logPath: string): boolean {
  let target: string
  try {
    target = realpathSync(logPath)
  } catch {
    return false
  }

  let entries: string[]
  try {
    entries = readdirSync("/proc/self/fd")
  } catch {
    return false
  }

  for (const entry of entries) {
    let opened: string
    try {
      opened = realpathSync(join("/proc/self/fd", entry))
    } catch {
      continue
    }
    if (opened !== target) continue

    try {
      const info = readFileSync(join("/proc/self/fdinfo", entry), "utf8")
      const flags = Number.parseInt(info.match(/^flags:\s*(\d+)$/m)?.[1] ?? "", 8)
      if (!Number.isNaN(flags) && (flags & 0o2000) !== 0) return true
    } catch {
      // Descriptor may close between readdirSync and readFileSync; inspect remaining descriptors.
    }
  }

  return false
}

// acquireRotationLock - take the lock of the rotation, so that two instances do not copy the
// same log into two archives. The lock is a file that only one instance can create; the lock
// of an instance that died is stale after a while and is removed then.
function acquireRotationLock(lockPath: string): (() => void) | undefined {
  try {
    const fd = openSync(lockPath, "wx")
    try {
      writeSync(fd, `${process.pid}\n`)
    } finally {
      closeSync(fd)
    }
    return () => {
      try {
        unlinkSync(lockPath)
      } catch {
        // Lock file was already removed or superseded by stale-lock cleanup.
      }
    }
  } catch {
    try {
      if (Date.now() - statSync(lockPath).mtimeMs > SERVER_LOG_LOCK_STALE_MS) {
        unlinkSync(lockPath)
        return acquireRotationLock(lockPath)
      }
    } catch {
      // Lock disappeared concurrently; caller will retry on the next interval.
    }
    return undefined
  }
}

// pruneServerLogArchives - keep the newest archives of the log of the server and remove the
// older ones, so that the archives cannot grow without a bound either.
function pruneServerLogArchives(logDir: string, keep: number) {
  const archives = readdirSync(logDir)
    .filter((name) => name.startsWith(SERVER_LOG_ARCHIVE_PREFIX) && name.endsWith(".log"))
    .map((name) => ({ path: join(logDir, name), mtime: statSync(join(logDir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)

  for (const archive of archives.slice(keep)) {
    try {
      unlinkSync(archive.path)
    } catch {
      // Best-effort archive pruning: ignore races when another rotation already removed it.
    }
  }
}
