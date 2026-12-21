/**
 * The port of OpenCode for the discipline of the worktree.
 *
 * The discipline lives in the setup of the discipline and asks an IDE for the abilities it
 * needs; this file is what OpenCode offers. It is the only place that knows the shape of
 * the context of the plugin of OpenCode - the setup itself knows no IDE.
 */

import type { SessionWorktreePort } from "../tools/session-worktree/port.js"
import type { WorktreeStrategy } from "../tools/session-worktree/strategy.js"

/** The parts of the context of the plugin of OpenCode the discipline of the worktree needs. */
export interface OpenCodeSessionWorktreeContext {
  readonly location?: {
    readonly directory?: string
    readonly project?: { readonly id?: string; readonly canonical?: string }
  }
  readonly session: {
    get(input: {
      readonly sessionID: string
    }): Promise<{ readonly projectID?: string; readonly location?: { readonly directory?: string } } | undefined>
    move(input: {
      readonly sessionID: string
      readonly directory: string
      readonly delivery?: "steer" | "queue"
    }): Promise<void>
    synthetic(input: {
      readonly sessionID: string
      readonly text: string
      readonly delivery?: "steer" | "queue"
    }): Promise<void>
  }
  readonly worktree: {
    transform(callback: (editor: { add(definition: WorktreeStrategy): void }) => void): Promise<unknown>
    refresh(input: { readonly projectID: string }): Promise<void>
    list(input: { readonly projectID: string }): Promise<unknown>
  }
  readonly event: {
    subscribe(options?: {
      readonly types?: readonly string[]
      readonly signal?: AbortSignal
    }): AsyncIterable<{ readonly type: string; readonly data?: unknown; readonly id?: string }>
  }
}

/**
 * The abilities of OpenCode, as the port of the discipline of the worktree.
 *
 * The move of a session is delivered as an inbox item (`delivery: "steer"`): it reaches the
 * session at a boundary of the turn, so the session continues in its worktree.
 */
export function createOpenCodeSessionWorktreePort(ctx: OpenCodeSessionWorktreeContext): SessionWorktreePort {
  return {
    canonicalDirectory: ctx.location?.project?.canonical ?? ctx.location?.directory ?? process.cwd(),

    moveHint: "Move this session into it (`opencode.session.move`).",

    async sessionGet(sessionId) {
      const info = await ctx.session.get({ sessionID: sessionId })
      return { projectId: info?.projectID, directory: info?.location?.directory }
    },

    async sessionMove(sessionId, directory) {
      await ctx.session.move({ sessionID: sessionId, directory, delivery: "steer" })
    },

    async sessionTell(sessionId, text) {
      await ctx.session.synthetic({ sessionID: sessionId, text, delivery: "steer" })
    },

    async registerStrategy(strategy) {
      await ctx.worktree.transform((editor) => {
        editor.add(strategy)
      })
    },

    async refreshProject(projectId) {
      await ctx.worktree.refresh({ projectID: projectId })
    },

    subscribe(signal) {
      return ctx.event.subscribe({ signal })
    },
  }
}
