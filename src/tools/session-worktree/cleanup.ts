/**
 * Safe cleanup of landed worktrees and collision-free worktree naming.
 *
 * When a session lands its branch on `main` via `rattorney land`, deleting the worktree
 * synchronously from inside the shell tool pulls the working directory out from under the
 * still-running OpenCode session. Instead, `rattorney land` leaves the landed mark
 * (`refs/landed/<branch>/<time>`) in place, and this module verifies that the worktree is
 * landed and clean so the discipline can move the idle session back to the primary checkout
 * first and then remove the worktree and branch.
 */

import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { git, gitCommonDir, gitSucceeds, isPrimaryCheckout } from "./git.js"
import type { SessionWorktreePort } from "./port.js"

const GIT_OPERATION_MARKERS = [
  "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "sequencer", "rebase-merge", "rebase-apply",
]

/** A linked worktree that has a valid landed mark and is clean enough to remove. */
export interface LandedWorktreeInfo {
  readonly directory: string
  readonly primary: string
  readonly branch: string
  readonly headSha: string
  readonly markRef: string
}

/** Result of removing a landed worktree and deleting its branch. */
export interface RemovalOutcome {
  readonly removedWorktree: boolean
  readonly deletedBranch: boolean
  readonly error?: string
}

/**
 * Find the newest landed mark for `branch` that points at `commit` and is not in the future.
 */
function findLandedMark(primary: string, branch: string, commit: string): string | undefined {
  let output: string
  try {
    output = git(primary, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      `refs/landed/${branch}/`,
    ])
  } catch {
    return undefined
  }

  const now = Date.now() / 1000
  let bestRef: string | undefined
  let bestTime = -1

  for (const line of output.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const space = trimmed.indexOf(" ")
    if (space <= 0) continue
    const ref = trimmed.slice(0, space)
    const target = trimmed.slice(space + 1).trim()
    if (target !== commit) continue

    const slash = ref.lastIndexOf("/")
    if (slash <= 0) continue
    const rawTime = ref.slice(slash + 1)
    // Current rattorney stamps replace colons and the decimal point in UTC ISO dates.
    const iso = rawTime.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z")
    const markTime = /^\d+$/.test(rawTime) ? Number(rawTime) : Date.parse(iso) / 1000
    if (!Number.isFinite(markTime)) continue
    if (markTime > now) continue

    if (markTime > bestTime) {
      bestTime = markTime
      bestRef = ref
    }
  }

  return bestRef
}

/** Whether a git operation (merge, rebase, cherry-pick, ...) is currently running in `directory`. */
function hasOperationInProgress(directory: string): boolean {
  for (const marker of GIT_OPERATION_MARKERS) {
    try {
      const markerPath = git(directory, ["rev-parse", "--path-format=absolute", "--git-path", marker]).trim()
      if (markerPath && existsSync(markerPath)) return true
    } catch {
      return true
    }
  }
  return false
}

/** Whether git marks `directory` as locked in `git worktree list --porcelain`. */
function isWorktreeLocked(primary: string, directory: string): boolean {
  let output: string
  try {
    output = git(primary, ["worktree", "list", "--porcelain"])
  } catch {
    return true
  }
  const target = resolve(directory)
  for (const block of output.split("\n\n")) {
    const lines = block.split("\n")
    const wtLine = lines.find((l) => l.startsWith("worktree "))
    if (!wtLine) continue
    if (resolve(wtLine.slice("worktree ".length).trim()) !== target) continue
    return lines.some((l) => l === "locked" || l.startsWith("locked "))
  }
  return false
}

/**
 * Inspect `directory` and return its landed-worktree details only if it is safe to remove.
 *
 * Returns `undefined` for the primary checkout, detached/main checkouts, missing directories,
 * unlanded branches, dirty trees, locked worktrees, or worktrees with a git operation running.
 */
export function findLandedWorktree(directory: string): LandedWorktreeInfo | undefined {
  if (!directory || !existsSync(directory)) return undefined
  let primary: string
  let branch: string
  let headSha: string
  try {
    if (isPrimaryCheckout(directory)) return undefined
    primary = dirname(gitCommonDir(directory))
    branch = git(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim()
    headSha = git(directory, ["rev-parse", "HEAD"]).trim()
  } catch {
    return undefined
  }
  if (!branch || branch === "main" || !headSha) return undefined
  const markRef = findLandedMark(primary, branch, headSha)
  if (!markRef) return undefined
  const hasOriginMain = gitSucceeds(primary, ["show-ref", "--verify", "--quiet", "refs/remotes/origin/main"])
  const targetRef = hasOriginMain ? "origin/main" : "main"
  if (!gitSucceeds(primary, ["merge-base", "--is-ancestor", headSha, targetRef])) return undefined
  try {
    if (git(directory, ["status", "--porcelain", "--untracked-files=normal"]).trim()) return undefined
  } catch {
    return undefined
  }
  if (hasOperationInProgress(directory) || isWorktreeLocked(primary, directory)) return undefined
  return { directory, primary, branch, headSha, markRef }
}

/** Whether the worktree's HEAD reflog exists and contains no commit/rebase/merge/cherry-pick history. */
function hasOnlyCreationReflog(directory: string): boolean {
  try {
    const logPath = git(directory, ["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"]).trim()
    if (!logPath || !existsSync(logPath)) return false
    const lines = readFileSync(logPath, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
    if (lines.length === 0) return false
    for (const line of lines) {
      const tab = line.indexOf("\t")
      if (tab < 0) continue
      const message = line.slice(tab + 1).trim()
      if (!message || message === "reset: moving to HEAD") continue
      return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Inspect `directory` and return its details only if it is an untouched, clean `session/*` worktree
 * whose HEAD is already in `main` or `origin/main` and whose reflog shows no commits.
 */
export function findUntouchedSessionWorktree(directory: string): LandedWorktreeInfo | undefined {
  if (!directory || !existsSync(directory)) return undefined
  let primary: string
  let branch: string
  let headSha: string
  try {
    if (isPrimaryCheckout(directory)) return undefined
    primary = dirname(gitCommonDir(directory))
    branch = git(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]).trim()
    headSha = git(directory, ["rev-parse", "HEAD"]).trim()
  } catch {
    return undefined
  }
  if (!branch.startsWith("session/") || !headSha) return undefined
  const inMain =
    gitSucceeds(primary, ["merge-base", "--is-ancestor", headSha, "main"]) ||
    gitSucceeds(primary, ["merge-base", "--is-ancestor", headSha, "origin/main"])
  if (!inMain) return undefined
  if (!hasOnlyCreationReflog(directory)) return undefined
  try {
    if (git(directory, ["status", "--porcelain", "--untracked-files=normal"]).trim()) return undefined
  } catch {
    return undefined
  }
  if (hasOperationInProgress(directory) || isWorktreeLocked(primary, directory)) return undefined
  return { directory, primary, branch, headSha, markRef: "" }
}

/**
 * Remove a landed (or untouched) worktree without `--force`, delete its branch using CAS on `headSha`,
 * and remove any matching landed marks pointing at `headSha`.
 */
export function removeLandedWorktree(info: LandedWorktreeInfo): RemovalOutcome {
  try {
    git(info.primary, ["worktree", "remove", info.directory])
  } catch (err) {
    return { removedWorktree: false, deletedBranch: false, error: String(err) }
  }

  let deletedBranch = false
  try {
    git(info.primary, ["update-ref", "-d", `refs/heads/${info.branch}`, info.headSha])
    deletedBranch = true
  } catch {
    // The worktree is already gone; leave the branch intact if it moved or is used elsewhere.
  }

  try {
    const refs = git(info.primary, [
      "for-each-ref",
      "--format=%(refname) %(objectname)",
      `refs/landed/${info.branch}/`,
    ])
    for (const line of refs.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const space = trimmed.indexOf(" ")
      if (space <= 0) continue
      const ref = trimmed.slice(0, space)
      const target = trimmed.slice(space + 1).trim()
      if (target !== info.headSha) continue
      try {
        git(info.primary, ["update-ref", "-d", ref, info.headSha])
      } catch {
        // Best-effort mark cleanup: ignore if the landed mark was already deleted or moved.
      }
    }
  } catch {
    // Best-effort ref enumeration: the worktree itself is already removed.
  }

  return { removedWorktree: true, deletedBranch }
}

/**
 * Wait briefly for the IDE to finish moving `sessionId` out of `oldDirectory` before the
 * directory is deleted.
 *
 * The move of a session is delivered at a boundary of the turn, so the session may still sit
 * in the worktree when the cleanup looks at it.
 */
export async function waitUntilMovedOut(
  port: SessionWorktreePort,
  sessionId: string,
  oldDirectory: string,
): Promise<boolean> {
  const oldResolved = resolve(oldDirectory)
  for (let i = 0; i < 20; i++) {
    try {
      const current = await port.sessionGet(sessionId)
      const dir = current?.directory
      if (dir && resolve(dir) !== oldResolved) return true
    } catch {
      return false
    }
    if (i + 1 < 20) await new Promise((r) => setTimeout(r, 100))
  }
  return false
}

/**
 * Pick a worktree directory name that does not collide with an existing directory or branch.
 *
 * Normally returns `baseName` (`<project>.<slug>`). If that directory or its derived branch
 * still exists (for example, an uncleaned or dirty earlier worktree), appends `-2`, `-3`, ...
 */
export function availableWorktreeName(
  root: string,
  baseName: string,
  branchFor: (source: string, worktreeDirectory: string) => string,
): string {
  const parent = dirname(root)
  for (let suffix = 1; suffix <= 100; suffix++) {
    const candidate = suffix === 1 ? baseName : `${baseName}-${suffix}`
    const wtDir = join(parent, candidate)
    const branch = branchFor(root, wtDir)
    if (!existsSync(wtDir) && !gitSucceeds(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])) {
      return candidate
    }
  }
  return `${baseName}-${Date.now()}`
}
