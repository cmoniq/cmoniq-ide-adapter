/**
 * The log of the discipline of the worktree.
 *
 * The discipline writes into the log of the server, so a session that goes wrong can be read
 * after the fact. A log that cannot be written never breaks a session: the message goes to
 * the error stream instead.
 */

import { appendFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

const LOG_DIR = join(process.env.HOME ?? "", ".opencode", "logs")
const LOG_FILENAME = "session-worktree.log"

/** Write a line into the log of the discipline; a broken log never breaks a session. */
export function writeSessionWorktreeLog(message: string): void {
  try {
    mkdirSync(LOG_DIR, { recursive: true })
    appendFileSync(join(LOG_DIR, LOG_FILENAME), `${new Date().toISOString()} ${message}\n`)
  } catch {
    console.error(`[session-worktree] ${message}`)
  }
}
