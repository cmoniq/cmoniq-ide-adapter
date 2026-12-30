/**
 * The files of the commits a tool call made in the worktree of the session.
 *
 * HEAD moves for two reasons: the call commits its own work, or it brings in commits that exist
 * already - a fast-forward, a rebase onto main, a reset. Only the first is the work of the call.
 * A difference of two commits cannot tell them apart; the reflog of the worktree can, because
 * git names in it how every commit became HEAD.
 */

import { git } from "../tools/session-worktree/git.js"
import { diffWorktreeHeads } from "./worktree-state.js"

/**
 * The reflog messages of a commit that was made in this worktree. Every other message - a
 * fast-forward, `rebase (start)`, `rebase (finish)`, `reset`, `checkout` - moves HEAD to a commit
 * that exists already.
 */
const OWN_COMMIT_MESSAGES = [
  /^(?:commit|cherry-pick|revert|am)\b/,
  /^(?:rebase|pull)\b[^:]*\((?:pick|reword|edit|squash|fixup|continue|merge)\)/,
  /^(?:merge|pull)\b.*: Merge made by /,
]

/** One movement of HEAD, as the reflog names it. */
interface HeadMovement {
  readonly commit: string
  readonly message: string
}

/**
 * The movements of HEAD since it was last at `beforeHead`, the newest first; undefined when the
 * reflog does not reach back to it.
 */
function headMovementsSince(worktree: string, beforeHead: string): HeadMovement[] | undefined {
  const movements: HeadMovement[] = []
  const entries = git(worktree, ["reflog", "show", "-z", "--format=%H %gs", "HEAD", "--"]).split("\0")
  for (const entry of entries) {
    const separator = entry.indexOf(" ")
    if (separator < 0) continue
    const commit = entry.slice(0, separator)
    if (commit === beforeHead) return movements
    movements.push({ commit, message: entry.slice(separator + 1) })
  }
  return undefined
}

/**
 * The files the commits changed. A merge commit names only the files that differ from all of its
 * parents: the conflicts that were resolved in it, and not what the merge brought in.
 */
function pathsOfCommits(worktree: string, commits: readonly string[]): Set<string> {
  if (commits.length === 0) return new Set()
  const output = git(worktree, ["show", "-c", "--no-renames", "--name-only", "--format=", "-z", ...commits, "--"])
  return new Set(output.split("\0").filter((path) => path.length > 0))
}

/**
 * The paths that differ between two states of HEAD because the call committed them.
 *
 * Without a reflog that reaches back to `beforeHead` nobody can say who made the commits. Every
 * path that differs is then reported: a foreign file too many is better than a lost own one.
 */
export function pathsOfOwnCommits(worktree: string, beforeHead: string, afterHead: string): string[] {
  const differing = diffWorktreeHeads(worktree, beforeHead, afterHead)
  if (differing.length === 0) return []
  try {
    const movements = headMovementsSince(worktree, beforeHead)
    if (movements === undefined) return differing
    const own = movements.filter(({ message }) => OWN_COMMIT_MESSAGES.some((pattern) => pattern.test(message)))
    const paths = pathsOfCommits(worktree, own.map(({ commit }) => commit))
    return differing.filter((path) => paths.has(path))
  } catch {
    // NOTE: a git that cannot answer must not hide the work of the call either.
    return differing
  }
}
