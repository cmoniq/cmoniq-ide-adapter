/**
 * The log of the discipline of the worktree.
 *
 * The discipline writes into the log of the server, so a session that goes wrong can be read
 * after the fact. A log that cannot be written never breaks a session: the message goes to
 * the error stream instead.
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs"
import { join } from "node:path"

const LOG_DIR = join(process.env.HOME ?? "", ".opencode", "logs")
const LOG_FILENAME = "session-worktree.log"
/** Size threshold at which `session-worktree.log` rotates to `.1.log` (2 MiB -> 4 MiB total cap). */
export const SESSION_WORKTREE_LOG_MAX_BYTES = 2 * 1024 * 1024

function maybeRotateLog(logPath: string, maxBytes: number): void {
  try {
    if (statSync(logPath).size >= maxBytes) {
      renameSync(logPath, logPath.replace(/\.log$/, ".1.log"))
    }
  } catch {
    // Missing log or concurrent rotation is benign.
  }
}

/** Write a line into the log of the discipline; a broken log never breaks a session. */
export function writeSessionWorktreeLog(
  message: string,
  options: { readonly logDir?: string; readonly maxBytes?: number } = {},
): void {
  const dir = options.logDir ?? LOG_DIR
  const maxBytes = options.maxBytes ?? SESSION_WORKTREE_LOG_MAX_BYTES
  const target = join(dir, LOG_FILENAME)
  try {
    mkdirSync(dir, { recursive: true })
    maybeRotateLog(target, maxBytes)
    appendFileSync(target, `${new Date().toISOString()} ${message}\n`)
  } catch {
    console.error(`[session-worktree] ${message}`)
  }
}
