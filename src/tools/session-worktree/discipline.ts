/**
 * The names of the worktree of a session.
 *
 * The worktree of a session belongs to rattorney: the lifecycle call of the session creates it,
 * and the names of the worktree live here, so the adapter finds the worktree of a session it
 * never created - the same convention rattorney uses (`<project>.<slug>`, the branch
 * `session/<slug>`).
 */

import { existsSync } from "node:fs"
import { basename, join } from "node:path"

/** The marker of a repository that declares the discipline of the worktree. */
export const WORKTREE_MARKER = ".rattorney/worktree.json"

/** Directory inside the primary checkout holding linked worktrees (excluded via `.git/info/exclude`). */
export const WORKTREES_DIR = ".worktrees"

/**
 * Whether the repository of a directory declares the worktree discipline.
 *
 * The marker is the configuration of rattorney for the repository.
 */
export function declaresDiscipline(root: string): boolean {
  return existsSync(join(root, WORKTREE_MARKER))
}

/**
 * The slug of a session id: the id without its prefix (`ses_dd8e21a7...` -> `dd8e21a7...`).
 *
 * The slug is what the branch of the worktree carries (`session/<slug>`).
 */
export function sessionSlug(sessionId: string): string {
  return sessionId.startsWith("ses_") ? sessionId.slice(4) : sessionId
}

/**
 * The name of the worktree of a session: `<project>.<slug>`.
 *
 * Kept for callers that format a human-readable label; the on-disk path lives under
 * `<root>/.worktrees/<slug>`.
 */
export function worktreeNameFor(root: string, sessionId: string): string {
  return `${basename(root)}.${sessionSlug(sessionId)}`
}

/** The path of the worktree of a session: inside `.worktrees/` under the primary checkout. */
export function sessionWorktreePath(root: string, sessionId: string): string {
  return join(root, WORKTREES_DIR, sessionSlug(sessionId))
}
