/**
 * The state of a worktree: the files git reports as changed, with a fingerprint of their
 * content.
 *
 * The fingerprint is what turns two snapshots into a difference: git reports "the file is
 * modified" for every state of a file, so two snapshots of a file compare equal unless the
 * content behind them is compared too.
 */

import { createHash } from "node:crypto"
import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs"
import { join } from "node:path"
import { git } from "../tools/session-worktree/git.js"

/** The fingerprint of a file that is not there. */
export const DELETED_FINGERPRINT = "deleted"

/** The state of a worktree: the path of every changed file and the fingerprint of its content. */
export type WorktreeState = ReadonlyMap<string, string>

/**
 * The state of the worktree, as git reports it.
 *
 * The ignore rules of the repository apply: git does not report a file the repository
 * ignores.
 */
export function readWorktreeState(worktree: string): WorktreeState {
  const state = new Map<string, string>()
  for (const path of changedPathsOfWorktree(worktree)) {
    state.set(path, fingerprintOf(join(worktree, path)))
  }
  return state
}

/**
 * The paths of the files the worktree has changed: created, changed, deleted and renamed.
 *
 * A worktree that is gone names no changed path: the session that removed it asks for the
 * paths of a directory that no longer exists (SRQ-AIA-011).
 */
function changedPathsOfWorktree(worktree: string): string[] {
  if (!existsSync(worktree)) return []
  let output: string
  try {
    output = git(worktree, ["status", "--porcelain", "-z", "--untracked-files=all"])
  } catch {
    // NOTE: a directory that is not a worktree names no changed path; the session that asks
    // for the paths of a broken worktree gets an empty answer instead of a failed call.
    return []
  }
  const paths: string[] = []
  const entries = output.split("\0")
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry === undefined || entry === "") continue
    const status = entry.slice(0, 2)
    const path = entry.slice(3)
    if (path === "") continue
    paths.push(path)
    if (status.includes("R") || status.includes("C")) {
      // A rename names two paths: the one before the call and the one after it. Git prints
      // the path before the call in the field that follows.
      const before = entries[index + 1]
      if (before !== undefined && before !== "") paths.push(before)
      index += 1
    }
  }
  return paths
}

/** Read the current HEAD commit SHA of a worktree, or undefined on an unborn/broken repo. */
export function readWorktreeHead(worktree: string): string | undefined {
  if (!existsSync(worktree)) return undefined
  try {
    const sha = git(worktree, ["rev-parse", "--verify", "HEAD"]).trim()
    return sha || undefined
  } catch {
    return undefined
  }
}

/** Paths changed in Git history between two commits in a worktree. */
export function diffWorktreeHeads(worktree: string, beforeHead: string, afterHead: string): string[] {
  if (beforeHead === afterHead || !existsSync(worktree)) return []
  try {
    const output = git(worktree, ["diff", "--name-only", "-z", beforeHead, afterHead])
    return output.split("\0").filter((entry) => entry.length > 0)
  } catch {
    return []
  }
}

/** The fingerprint of a file: the hash of its content, or the mark of a file that is gone. */
export function fingerprintOf(path: string): string {
  try {
    if (lstatSync(path).isSymbolicLink()) return `link:${readlinkSync(path)}`
    return createHash("sha256").update(readFileSync(path)).digest("hex")
  } catch {
    return DELETED_FINGERPRINT
  }
}

/** Options for worktree-aware diffing between two states. */
export interface ChangedPathsBetweenOptions {
  /** Worktree root on disk, used to avoid false positives when `git commit` cleans unchanged dirty files. */
  readonly worktree?: string
  /** Repo-relative paths changed between `beforeHead` and `afterHead` when `HEAD` moved. */
  readonly committedPaths?: readonly string[]
}

/**
 * The paths that differ between two states of a worktree.
 *
 * A path is reported when it was not there before, when it is gone now, or when the content
 * behind it is not the content that was there before. When `worktree` is supplied, a path that
 * left `git status` only because its exact bytes were committed (no on-disk content change) is
 * not reported again, while files written and committed in the same call are caught via
 * `committedPaths`.
 */
export function changedPathsBetween(
  before: WorktreeState,
  after: WorktreeState,
  options?: ChangedPathsBetweenOptions,
): string[] {
  const worktree = options?.worktree
  const changed = new Set<string>()
  const unchangedOnCommit = new Set<string>()

  for (const [path, fingerprint] of after) {
    if (before.get(path) !== fingerprint) changed.add(path)
  }
  for (const [path, beforeFingerprint] of before) {
    if (after.has(path)) continue
    if (worktree && fingerprintOf(join(worktree, path)) === beforeFingerprint) {
      unchangedOnCommit.add(path)
      continue
    }
    changed.add(path)
  }
  for (const path of options?.committedPaths ?? []) {
    if (unchangedOnCommit.has(path)) continue
    changed.add(path)
  }
  return [...changed].sort()
}
