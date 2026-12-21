/**
 * The port of Codex for the discipline of the worktree.
 *
 * Codex cannot move a running session into another folder: the CLI has no command for it, and
 * the ChatGPT app binds a thread to the folder it was started in. The discipline of the worktree
 * therefore does what Codex allows - it tells the session where to work, and the session
 * changes its files in the worktree of the session that rattorney created.
 *
 * The session id of Codex is the id of its thread, and the payload of the hook names the folder
 * the session works in.
 */

import type { SessionWorktreePort } from "../tools/session-worktree/port.js"
import type { WorktreeStrategy } from "../tools/session-worktree/strategy.js"

/** The parts of the session of Codex the discipline of the worktree needs. */
export interface CodexSessionWorktreeContext {
  /** The folder the session of Codex works in: the payload of the hook names it. */
  readonly directory?: string
  /** The id of the session of Codex: the id of its thread. */
  readonly sessionId: string
  /** Hand a message to the session of Codex: the answer of the hook carries it. */
  readonly tell?: (text: string) => void | Promise<void>
  /** The events of the session of Codex: the hooks of the session are its events. */
  readonly events?: AsyncIterable<{ readonly type: string; readonly data?: unknown }>
}

/**
 * The abilities of Codex, as the port of the discipline of the worktree.
 *
 * The worktree of the session is created by rattorney (`rattorney worktree create`): the port
 * names the worktree, and the implementation runs the command. The move of the session is the
 * one ability Codex does not have - the session stays where it was started and is told where
 * to work.
 */
export function createCodexSessionWorktreePort(ctx: CodexSessionWorktreeContext): SessionWorktreePort {
  return {
    canonicalDirectory: ctx.directory ?? process.cwd(),

    moveHint: "Codex cannot move a running session into another folder: start the next session in the worktree of this one.",

    async sessionGet(sessionId) {
      return { projectId: sessionId, directory: ctx.directory }
    },

    async sessionMove() {
      throw new Error(
        "Codex cannot move a running session into another folder: the CLI has no command for it " +
          "and the ChatGPT app binds a thread to the folder it was started in.",
      )
    },

    async sessionTell(_sessionId, text) {
      if (!ctx.tell) throw new Error("the session of Codex has no channel for a message")
      await ctx.tell(text)
    },

    async registerStrategy(_strategy: WorktreeStrategy) {
      // Codex holds no registry of worktrees: the list of them belongs to rattorney.
    },

    async refreshProject(_projectId) {
      // Codex holds no registry of worktrees: the list of them belongs to rattorney.
    },

    subscribe(signal) {
      return ctx.events ?? emptyEvents(signal)
    },
  }
}

/** The events of a session of Codex that has none: the stream ends at once. */
async function* emptyEvents(signal: AbortSignal): AsyncIterable<{ readonly type: string; readonly data?: unknown }> {
  if (signal.aborted) return
}
