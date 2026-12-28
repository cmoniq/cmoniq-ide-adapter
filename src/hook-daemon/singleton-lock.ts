import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"

/** Filesystem inode identity used to prevent unlinking a file created by another process. */
export interface FileIdentity {
  readonly dev: number
  readonly ino: number
}

/** Handle representing exclusive ownership of a hook daemon singleton lockfile. */
export interface DaemonLockHandle {
  readonly lockPath: string
  readonly identity: FileIdentity | undefined
  readonly release: () => void
}

/** Error thrown when another live hook daemon already owns the target socket lock. */
export class HookDaemonAlreadyRunningError extends Error {
  readonly code = "EALREADY"
  readonly ownerPid: number | undefined

  constructor(lockPath: string, ownerPid: number | undefined) {
    super(
      ownerPid !== undefined
        ? `hook daemon already running for ${lockPath} (pid=${ownerPid})`
        : `hook daemon startup already in progress for ${lockPath}`,
    )
    this.name = "HookDaemonAlreadyRunningError"
    this.ownerPid = ownerPid
  }
}

/** Resolve the singleton lockfile path paired with one Unix domain socket path. */
export function hookDaemonLockPath(socketPath: string): string {
  return `${socketPath}.lock`
}

/** Resolve the short-lived client spawn-gate path paired with one Unix domain socket path. */
export function hookDaemonSpawnGatePath(socketPath: string): string {
  return `${socketPath}.spawning`
}

/** Read `(dev, ino)` identity of `filePath`, or `undefined` when absent/unreadable. */
export function statFileIdentity(filePath: string): FileIdentity | undefined {
  try {
    const info = statSync(filePath)
    return { dev: info.dev, ino: info.ino }
  } catch {
    return undefined
  }
}

/** True when both file identities exist and point to the exact same filesystem inode. */
export function sameFileIdentity(a: FileIdentity | undefined, b: FileIdentity | undefined): boolean {
  return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino
}

/** Unlink `filePath` only when it still refers to the exact inode owned by this process. */
export function safeUnlinkIfSameInode(filePath: string, expected: FileIdentity | undefined): void {
  if (!expected) return
  if (!sameFileIdentity(statFileIdentity(filePath), expected)) return
  try {
    unlinkSync(filePath)
  } catch {
    // Best-effort cleanup; ignore concurrent removal.
  }
}

/** True when `pid` refers to a currently live (non-zombie) OS process. */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false
  }
  if (process.platform === "linux") {
    try {
      const status = readFileSync(`/proc/${pid}/status`, "utf8")
      if (/^State:\s*Z\b/m.test(status)) return false
    } catch {
      // Ignore if /proc is unavailable or process exited concurrently.
    }
  }
  return true
}

/** Parse the owner PID written on the first field of a daemon lockfile. */
export function readLockOwnerPid(lockPath: string): number | undefined {
  try {
    const pidText = readFileSync(lockPath, "utf8").trim().split(/\s+/)[0] ?? ""
    if (!/^\d+$/.test(pidText)) return undefined
    const pid = Number(pidText)
    return Number.isInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

const DEFAULT_LOCK_CREATION_GRACE_MS = 2000
const MAX_LOCK_ATTEMPTS = 3

/**
 * Atomically claim exclusive ownership of `lockPath` (`O_CREAT | O_EXCL`).
 *
 * Reclaims locks whose owner PID is dead (using inode-checked unlink so two reclaimers cannot
 * delete a third winner's fresh lock) and throws `HookDaemonAlreadyRunningError` (`EALREADY`)
 * whenever a live peer already owns or is actively creating the lock.
 */
export function acquireDaemonLock(
  lockPath: string,
  creationGraceMs: number = DEFAULT_LOCK_CREATION_GRACE_MS,
): DaemonLockHandle {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < MAX_LOCK_ATTEMPTS; attempt += 1) {
    try {
      const fd = openSync(lockPath, "wx", 0o600)
      try {
        writeFileSync(fd, `${process.pid}\n`, "utf8")
      } finally {
        closeSync(fd)
      }
      const identity = statFileIdentity(lockPath)
      let released = false
      return {
        lockPath,
        identity,
        release: () => {
          if (released) return
          released = true
          safeUnlinkIfSameInode(lockPath, identity)
        },
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      let statInfo: { dev: number; ino: number; mtimeMs: number } | undefined
      try {
        const info = statSync(lockPath)
        statInfo = { dev: info.dev, ino: info.ino, mtimeMs: info.mtimeMs }
      } catch {
        // Disappeared concurrently; retry immediately.
        continue
      }
      const ownerPid = readLockOwnerPid(lockPath)
      if (ownerPid !== undefined && isPidAlive(ownerPid)) {
        throw new HookDaemonAlreadyRunningError(lockPath, ownerPid)
      }
      if (ownerPid === undefined && Date.now() - statInfo.mtimeMs < creationGraceMs) {
        throw new HookDaemonAlreadyRunningError(lockPath, undefined)
      }
      safeUnlinkIfSameInode(lockPath, { dev: statInfo.dev, ino: statInfo.ino })
    }
  }
  throw new HookDaemonAlreadyRunningError(lockPath, readLockOwnerPid(lockPath))
}
