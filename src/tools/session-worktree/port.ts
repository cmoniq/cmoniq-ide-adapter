/**
 * What the IDE must be able to do for the discipline of the worktree.
 *
 * The worktree of a session belongs to rattorney: the IDE does not create it. The discipline is
 * the same in every IDE, but the IDEs differ in what they can do: only an IDE that can move a
 * session into a checkout can carry the discipline. The setup of the discipline asks for those
 * abilities through this port - an IDE without a port is only watched.
 */

import type { WorktreeStrategy } from "./strategy.js"

/** Where a session works and which project it belongs to. */
export interface SessionWorktreeLocation {
  readonly projectId?: string
  readonly directory?: string
}

/** The abilities of an IDE that the discipline of the worktree needs. */
export interface SessionWorktreePort {
  /** The canonical directory of the project: the checkout the sessions of the location work in. */
  readonly canonicalDirectory: string
  /** How a session of this IDE moves into a directory: the way out the session is given. */
  readonly moveHint: string
  /** Where the session works and which project it belongs to. */
  sessionGet(sessionId: string): Promise<SessionWorktreeLocation | undefined>
  /** Move the session into a directory; the move is delivered at a boundary of the turn. */
  sessionMove(sessionId: string, directory: string): Promise<void>
  /** Tell the session what happened, in the session itself. */
  sessionTell(sessionId: string, text: string): Promise<void>
  /** Register the strategy of the worktree: a worktree with a branch of its own. */
  registerStrategy(strategy: WorktreeStrategy): Promise<void>
  /** Let the server discover the checkouts of the project. */
  refreshProject(projectId: string): Promise<void>
  /** The events of the bus of the IDE. */
  subscribe(signal: AbortSignal): AsyncIterable<{ readonly type: string; readonly data?: unknown }>
}
