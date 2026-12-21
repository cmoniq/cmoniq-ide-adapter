import { appendFileSync } from "node:fs"

/**
 * The session id hand-off of Claude Code.
 *
 * Claude Code reads the file of `CLAUDE_ENV_FILE` before every command of the session. The
 * session writes its id into that file, so the commit gate of the repository knows that a
 * commit is the commit of an agent and asks for an approval, while the developer's own commits keep
 * the trust of the owner.
 */

/** The environment variable that names the file Claude Code reads before every command. */
export const CLAUDE_ENV_FILE = "CLAUDE_ENV_FILE"

/** The variable the commit gate reads to know the session a commit belongs to. */
export const SESSION_ID_VARIABLE = "RATTORNEY_SESSION_ID"

/**
 * The session names itself in the file Claude Code reads.
 *
 * A file that cannot be written is no reason to break the session: the commit gate then sees
 * the commit as the commit of a person, which is the old behaviour.
 */
export function writeSessionEnv(sessionId: string, envFile: string | undefined): void {
  if (!envFile || !sessionId) return
  try {
    appendFileSync(envFile, `export ${SESSION_ID_VARIABLE}=${sessionId}\n`)
  } catch {
    // The session goes on without naming itself.
  }
}
