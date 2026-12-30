/** The run of the commands with which an IDE registers a plugin. */
import { spawnSyncCommand } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"

/** The longest time one command of an IDE may take. */
export const REGISTRATION_COMMAND_TIMEOUT_MS = 60_000

/** How much of the answer of a failed command is passed on. */
const FAILURE_DETAIL_LENGTH = 400

/** Options for running IDE plugin registration commands. */
export interface RunRegistrationCommandsOptions {
  /** Maximum time in milliseconds to wait for each registration command (defaults to 60 s). */
  readonly timeoutMs?: number
}

function formatTimeoutDuration(timeoutMs: number): string {
  const seconds = timeoutMs / 1000
  return Number.isInteger(seconds) ? `${seconds} s` : `${seconds.toFixed(1)} s`
}

/** Run the commands in their order up to the first that fails; its reason, or undefined when all passed. */
export function runRegistrationCommands(
  commands: readonly (readonly string[])[],
  env: NodeJS.ProcessEnv,
  options: RunRegistrationCommandsOptions = {},
): string | undefined {
  const timeoutMs = options.timeoutMs ?? REGISTRATION_COMMAND_TIMEOUT_MS
  for (const [program, ...args] of commands) {
    const commandLine = [program, ...args].join(" ")
    let run
    try {
      connectTo("agents", "cli")
      run = spawnSyncCommand(program, args, { env, encoding: "utf8", timeout: timeoutMs })
    } catch (error) {
      const cause = error instanceof Error ? error.message : String(error)
      return `${commandLine} failed (${cause})`
    }
    if (run.status === 0) continue
    const answer = `${run.stderr ?? ""}${run.stdout ?? ""}`.trim().slice(0, FAILURE_DETAIL_LENGTH)
    const errorCode = (run.error as NodeJS.ErrnoException | undefined)?.code
    if (errorCode === "ETIMEDOUT") {
      return (
        `${commandLine} timed out after ${formatTimeoutDuration(timeoutMs)} waiting for ${program} to finish registration` +
        ` — run \`${commandLine}\` yourself to see what it waits for, then re-run init/update` +
        `${answer ? ` (${answer})` : ""}`
      )
    }
    const cause = run.error?.message ?? `exit ${run.status ?? run.signal}`
    return `${commandLine} failed (${cause})${answer ? `: ${answer}` : ""}`
  }
  return undefined
}
