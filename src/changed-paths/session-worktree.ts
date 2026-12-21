/**
 * The worktree of a session.
 *
 * The attribution of a change to a session needs a boundary that only one session writes in.
 * The discipline of the worktree gives it: every session that changes files works in a
 * worktree of its own, and the branch of that worktree carries the name of the session.
 *
 * Git answers what changed in a checkout, never who changed it. A change in a shared
 * checkout therefore belongs to no session - the worktree of the session is the boundary,
 * not a snapshot of every checkout of the repository.
 */

import { existsSync } from "node:fs"
import { join } from "node:path"
import { git, gitRoot } from "../tools/session-worktree/git.js"
import { parseWorktreeList } from "../tools/session-worktree/strategy.js"

/** The file a repository declares the discipline of the worktree with. */
export const WORKTREE_DISCIPLINE_MARKER = ".rattorney/worktree.json"

/** The prefix of the branch of the worktree of a session. */
const SESSION_BRANCH_PREFIX = "session/"

/**
 * The branch of the worktree of a session: `session/<slug>` - the slug without the `ses_`
 * prefix of the id of the session.
 */
export function sessionBranch(sessionId: string): string {
  return `${SESSION_BRANCH_PREFIX}${sessionId.replace(/^ses_/, "")}`
}

/**
 * The worktree of a session, in the repository of the directory.
 *
 * undefined when the session has no worktree of its own: a session without a worktree of its
 * own shares its checkout with other sessions, and git cannot say which of them wrote a
 * file.
 */
export function sessionWorktree(sessionId: string, directory: string): string | undefined {
  let output: string
  try {
    output = git(directory, ["worktree", "list", "--porcelain"])
  } catch {
    return undefined
  }
  const branch = sessionBranch(sessionId)
  for (const entry of parseWorktreeList(output)) {
    if (entry.branch === branch) return entry.directory
  }
  return undefined
}

/**
 * Whether the repository of the directory declares the discipline of the worktree.
 *
 * A repository without the marker is left alone: the sessions of such a repository share
 * their checkout, and no change of that checkout is attributed to a session.
 */
export function declaresWorktreeDiscipline(directory: string): boolean {
  try {
    return existsSync(join(gitRoot(directory), WORKTREE_DISCIPLINE_MARKER))
  } catch {
    return false
  }
}

/**
 * The worktree of the session, when the repository declares the discipline of the worktree.
 *
 * undefined in every other case - the caller then attributes no change to the session.
 */
export function worktreeOfSession(sessionId: string, directory: string): string | undefined {
  if (!declaresWorktreeDiscipline(directory)) return undefined
  return sessionWorktree(sessionId, directory)
}
