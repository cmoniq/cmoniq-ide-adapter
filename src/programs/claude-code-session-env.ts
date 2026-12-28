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

/** The variable tools read to know which agentic IDE owns a handed-off command (SRQ-AIA-012). */
export const PROGRAM_VARIABLE = "RATTORNEY_PROGRAM"

/** Canonical IDE name written alongside the Claude Code session id. */
const CLAUDE_CODE_PROGRAM = "claude-code"

/**
 * The session names itself and its agentic IDE in the file Claude Code reads.
 *
 * A file that cannot be written is no reason to break the session: the commit gate then sees
 * the commit as the commit of a person, which is the old behaviour.
 */
export function writeSessionEnv(sessionId: string, envFile: string | undefined): void {
  if (!envFile || !sessionId) return
  try {
    appendFileSync(
      envFile,
      `export ${SESSION_ID_VARIABLE}=${sessionId}\nexport ${PROGRAM_VARIABLE}=${CLAUDE_CODE_PROGRAM}\n`,
    )
  } catch {
    // The session goes on without naming itself.
  }
}
