/**
 * The cleanup of a landed worktree.
 *
 * The worktree of a session belongs to rattorney: the landing keeps the worktree of a session
 * alive until the turn of the session ends (the session has to leave the directory before it
 * disappears), and the adapter removes it then - the IDE alone knows when a turn ends.
 */

import { dirname, join } from "node:path"
import {
  findLandedWorktree,
  findUntouchedSessionWorktree,
  removeLandedWorktree,
  waitUntilMovedOut,
} from "./cleanup.js"
import { declaresDiscipline, sessionWorktreePath, worktreeNameFor } from "./discipline.js"
import { writeSessionWorktreeLog } from "./log.js"
import type { SessionWorktreeLocation, SessionWorktreePort } from "./port.js"

/** Sessions currently inside the cleanup (prevents races). */
const inFlightSessions = new Set<string>()

/**
 * On the end of a turn (or the close of a session for untouched worktrees), move the session
 * back to the primary checkout and remove the worktree.
 *
 * The worktree of the session is the one rattorney created: the adapter looks it up by the
 * convention of the names, and by the directory the session works in - a session that was moved
 * into its worktree carries it in its own directory.
 */
export async function cleanupLandedWorktree(
  port: SessionWorktreePort,
  sessionId: string,
  includeUntouched = false,
): Promise<void> {
  if (inFlightSessions.has(sessionId)) return
  inFlightSessions.add(sessionId)
  try {
    let info: SessionWorktreeLocation | undefined
    try {
      info = await port.sessionGet(sessionId)
    } catch {
      info = undefined
    }
    const candidates = [
      info?.directory,
      sessionWorktreePath(port.canonicalDirectory, sessionId),
      includeUntouched
        ? join(dirname(port.canonicalDirectory), worktreeNameFor(port.canonicalDirectory, sessionId))
        : undefined,
    ].filter((directory): directory is string => typeof directory === "string")

    let landed
    for (const directory of candidates) {
      landed =
        findLandedWorktree(directory) ??
        (includeUntouched ? findUntouchedSessionWorktree(directory) : undefined)
      if (landed) break
    }
    if (!landed || !declaresDiscipline(landed.primary)) return

    if (info?.directory && info.directory !== landed.primary) {
      try {
        await port.sessionMove(sessionId, landed.primary)
      } catch (err) {
        writeSessionWorktreeLog(`could not move idle session ${sessionId} out of ${landed.directory}: ${String(err)}`)
        return
      }
      if (!(await waitUntilMovedOut(port, sessionId, landed.directory))) {
        writeSessionWorktreeLog(`session ${sessionId} did not leave ${landed.directory}; keeping landed worktree`)
        return
      }
    }
    const outcome = removeLandedWorktree(landed)
    if (outcome.removedWorktree) {
      const kind = landed.markRef ? "landed" : "untouched"
      writeSessionWorktreeLog(
        `removed ${kind} worktree ${landed.directory} (branch ${landed.branch} deleted=${outcome.deletedBranch}) for session ${sessionId}`,
      )
      if (info?.projectId) {
        try {
          await port.refreshProject(info.projectId)
        } catch {}
      }
    } else if (outcome.error) {
      writeSessionWorktreeLog(`could not remove worktree ${landed.directory}: ${outcome.error}`)
    }
  } finally {
    inFlightSessions.delete(sessionId)
  }
}
