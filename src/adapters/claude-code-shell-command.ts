import { closeSync, fstatSync, openSync, readSync } from "node:fs"

/**
 * How much of the end of the transcript is searched.
 *
 * The command stands right before the first tool call of its turn, and the search runs at
 * every tool call, so it must stay cheap on a transcript of many megabytes.
 */
const SEARCHED_BYTES = 4 * 1024 * 1024

/** The tag Claude Code puts around a command that the developer ran with the `!` prefix. */
const COMMAND_OPEN = "<bash-input>"
const COMMAND_CLOSE = "</bash-input>"

/**
 * The command the developer ran with the `!` prefix as the prompt with this id.
 *
 * Claude Code calls no hook for such a command (seen with 2.1.358): only the transcript holds
 * it. A row counts by its fields and never by its text alone, because the result of a tool can
 * show the same tag. Undefined when the prompt is no command or the transcript is unreadable.
 */
export function readShellCommand(transcriptPath: string, promptId: string): string | undefined {
  for (const line of readEnd(transcriptPath).split("\n")) {
    if (!line.includes(COMMAND_OPEN) || !line.includes(promptId)) continue
    const command = commandOfRow(line, promptId)
    if (command) return command
  }
  return undefined
}

/** The command of a row of the transcript, when the row is a command of the developer. */
function commandOfRow(line: string, promptId: string): string | undefined {
  let row: { type?: unknown; isSidechain?: unknown; promptId?: unknown; message?: { content?: unknown } } | null
  try {
    row = JSON.parse(line)
  } catch {
    // The first line of the searched part can be cut, and the last one can still be written.
    return undefined
  }
  if (row?.type !== "user" || row.isSidechain === true || row.promptId !== promptId) return undefined
  const content = row.message?.content
  if (typeof content !== "string" || !content.startsWith(COMMAND_OPEN)) return undefined
  const end = content.lastIndexOf(COMMAND_CLOSE)
  return end === -1 ? undefined : content.slice(COMMAND_OPEN.length, end).trim()
}

/** The end of the transcript - empty when it cannot be read: a hook never fails for that. */
function readEnd(path: string): string {
  let file: number | undefined
  try {
    file = openSync(path, "r")
    const { size } = fstatSync(file)
    const start = Math.max(0, size - SEARCHED_BYTES)
    const end = Buffer.alloc(size - start)
    readSync(file, end, 0, end.length, start)
    return end.toString("utf8")
  } catch {
    return ""
  } finally {
    if (file !== undefined) closeSync(file)
  }
}
