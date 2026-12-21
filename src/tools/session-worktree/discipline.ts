/**
 * The names of the worktree of a session.
 *
 * The worktree of a session belongs to rattorney: the lifecycle call of the session creates it,
 * and the names of the worktree live here, so the adapter finds the worktree of a session it
 * never created - the same convention rattorney uses (`<project>.<slug>`, the branch
 * `session/<slug>`).
 */

import { existsSync } from "node:fs"
import { basename, dirname, join } from "node:path"

/** The marker of a repository that declares the discipline of the worktree. */
export const WORKTREE_MARKER = ".rattorney/worktree.json"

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
 * It follows the convention of the worktrees of this machine (`~/simon_ide.<name>`).
 */
export function worktreeNameFor(root: string, sessionId: string): string {
  return `${basename(root)}.${sessionSlug(sessionId)}`
}

/** The path of the worktree of a session: a sibling of the checkout of the project. */
export function sessionWorktreePath(root: string, sessionId: string): string {
  return join(dirname(root), worktreeNameFor(root, sessionId))
}
