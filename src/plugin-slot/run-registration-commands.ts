/** The run of the commands with which an IDE registers a plugin. */
import { spawnSync } from "node:child_process"

/** The longest time one command of an IDE may take. */
const COMMAND_TIMEOUT_MS = 60_000

/** How much of the answer of a failed command is passed on. */
const FAILURE_DETAIL_LENGTH = 400

/** Run the commands in their order up to the first that fails; its reason, or undefined when all passed. */
export function runRegistrationCommands(
  commands: readonly (readonly string[])[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  for (const [program, ...args] of commands) {
    const run = spawnSync(program, args, { env, encoding: "utf8", timeout: COMMAND_TIMEOUT_MS })
    if (run.status === 0) continue
    const cause = run.error?.message ?? `exit ${run.status ?? run.signal}`
    const answer = `${run.stderr ?? ""}${run.stdout ?? ""}`.trim().slice(0, FAILURE_DETAIL_LENGTH)
    return `${[program, ...args].join(" ")} failed (${cause})${answer ? `: ${answer}` : ""}`
  }
  return undefined
}
