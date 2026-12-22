/**
 * The setup of the discipline of the worktree.
 *
 * The worktree of a session belongs to rattorney: the adapter does not create it. What the IDE
 * alone can do it keeps - the strategy of the worktree (a worktree with a branch of its own, so
 * the landing can land it) and the removal of the worktree of a session whose branch has landed,
 * at the end of the turn.
 */

import { claimEventOnce } from "../../event-claim.js"
import type { AgenticIde } from "../../events.js"
import { isRuntimeToggleEnabled } from "../../runtime-toggles.js"
import { cleanupLandedWorktree } from "./cleanup-landed-worktree.js"
import { declaresDiscipline } from "./discipline.js"
import { gitRoot } from "./git.js"
import { writeSessionWorktreeLog } from "./log.js"
import type { SessionWorktreePort } from "./port.js"
import { createStrategy } from "./strategy.js"

/** Events that signal a session turn ended (V1 `session.idle` + V2 `session.execution.*`). */
const TURN_END_EVENTS = new Set([
  "session.idle",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
])

/** Events that signal a session was closed/discarded and an untouched worktree may be reclaimed. */
const SESSION_CLOSED_EVENTS = new Set(["session.archived", "session.deleted"])

/** Built-in tool id used when evaluating runtime toggles for session-worktree cleanup. */
const SESSION_WORKTREE_TOOL_ID = "session-worktree"

/** Optional runtime toggle context for session-worktree bus cleanup. */
export interface SessionWorktreeOptions {
  /** Target agentic IDE id for per-IDE toggle checks. */
  readonly ide?: AgenticIde
  /** Environment checked for runtime toggles. */
  readonly env?: NodeJS.ProcessEnv
}

export interface SessionWorktreeSetup {
  /** Resolves when the strategy is registered - the discipline acts only then. */
  readonly ready: Promise<void>
  /** Stops the discipline: the strategy stays, the subscription to the bus ends. */
  readonly close: () => void
}

/**
 * The setup of the discipline: register the strategy and watch the bus of the IDE.
 *
 * The bus names the end of a turn and the close of a session; a worktree whose branch has
 * landed is removed then, and the session goes back to the primary checkout.
 */
export function setupSessionWorktree(
  port: SessionWorktreePort,
  options: SessionWorktreeOptions = {},
): SessionWorktreeSetup {
  const controller = new AbortController()
  const projectDirectory = port.canonicalDirectory

  const ready = (async () => {
    let root: string
    try {
      root = gitRoot(projectDirectory)
    } catch {
      // A project that is not a checkout of a repository has no worktrees to manage.
      return
    }
    if (!declaresDiscipline(root)) {
      writeSessionWorktreeLog(`the project ${projectDirectory} does not declare the worktree discipline`)
      return
    }

    try {
      await port.registerStrategy(createStrategy())
      writeSessionWorktreeLog(`the strategy of the harness is registered for ${root}`)
    } catch (err) {
      writeSessionWorktreeLog(`the strategy of the harness could not be registered for ${root}: ${String(err)}`)
      return
    }

    // A prompt waits for registration only. The bus stays open for the entire session.
    void listen()
  })()

  async function listen() {
    try {
      for await (const event of port.subscribe(controller.signal)) {
        const isTurnEnd = TURN_END_EVENTS.has(event.type)
        const isClosed = SESSION_CLOSED_EVENTS.has(event.type)
        if (!isTurnEnd && !isClosed) continue
        if (!isRuntimeToggleEnabled({ ide: options.ide, tool: SESSION_WORKTREE_TOOL_ID, env: options.env })) {
          continue
        }
        if (!claimEventOnce(SESSION_WORKTREE_TOOL_ID, event)) continue
        const payload = (event.data as { sessionID?: string } | undefined) ?? {}
        const sessionId = payload.sessionID
        if (!sessionId) continue
        await cleanupLandedWorktree(port, sessionId, isClosed)
      }
    } catch {
      // Aborted on the teardown of the discipline.
    }
  }

  return { ready, close: () => controller.abort() }
}
