import { closeSync, fstatSync, openSync, readSync } from "node:fs"

/** The type of the entry of the transcript that a prompt of the developer leaves. */
export const USER_INPUT_ENTRY = "USER_INPUT"

/** The type of the entry of the transcript that holds the message of a wakeup once flushed. */
export const SYSTEM_MESSAGE_ENTRY = "SYSTEM_MESSAGE"

/** The `source` Antigravity stamps on hook-injected messages (`SessionStart`, `PreInvocation`). */
const HOOK_INJECTED_SOURCE = "SYSTEM_SDK"

/** Maximum trailing JSONL lines scanned to skip hook-injected `SYSTEM_SDK` messages and wakeup flushes. */
const MAX_TAIL_LINES = 16

/** The last live entry of the transcript of Antigravity. */
export interface TranscriptTail {
  readonly type: string
  readonly content?: string
}

/** One parsed trailing transcript entry inspected while resolving turn origin. */
interface ParsedTranscriptEntry {
  readonly stepIndex?: number
  readonly type: string
  readonly source?: string
  readonly content?: string
}

function isHookInjectedMessage(entry: ParsedTranscriptEntry): boolean {
  return entry.type === SYSTEM_MESSAGE_ENTRY && entry.source === HOOK_INJECTED_SOURCE
}

function toTranscriptTail(entry: ParsedTranscriptEntry): TranscriptTail {
  return { type: entry.type, ...(entry.content !== undefined ? { content: entry.content } : {}) }
}

/**
 * Read up to `maxLines` non-empty trailing lines from an open JSONL file descriptor in
 * chronological order without scanning more than 4 MB from EOF.
 */
function readTrailingTranscriptLines(fd: number, size: number, maxLines: number): string[] {
  let end = size
  while (end > 0) {
    const probe = Buffer.alloc(1)
    readSync(fd, probe, 0, 1, end - 1)
    if (probe[0] !== 0x0a && probe[0] !== 0x0d) break
    end -= 1
  }
  if (end === 0) return []
  const maxScan = Math.min(end, 4 * 1024 * 1024)
  const chunkSize = 65536
  let cursor = end
  let bytesRead = 0
  let carry = ""
  const reversed: string[] = []
  while (cursor > 0 && bytesRead < maxScan && reversed.length < maxLines) {
    const step = Math.min(chunkSize, cursor, maxScan - bytesRead)
    const nextCursor = cursor - step
    const buf = Buffer.alloc(step)
    readSync(fd, buf, 0, step, nextCursor)
    bytesRead += step
    cursor = nextCursor
    const text = buf.toString("utf8") + carry
    const parts = text.split("\n")
    carry = cursor > 0 ? (parts.shift() ?? "") : ""
    for (let i = parts.length - 1; i >= 0 && reversed.length < maxLines; i -= 1) {
      const line = parts[i]!.replace(/\r$/, "")
      if (line.length > 0) reversed.push(line)
    }
  }
  if (cursor === 0 && carry.length > 0 && reversed.length < maxLines) {
    const line = carry.replace(/\r$/, "")
    if (line.length > 0) reversed.push(line)
  }
  return reversed.reverse()
}

/**
 * Select the turn-opening entry from the parsed trailing transcript lines.
 *
 * Hook-injected `SYSTEM_SDK` messages (`SessionStart`, earlier `PreInvocation` hooks) can flush
 * right at `step_index >= initialNumSteps` before this hook runs, and a live wakeup's `SYSTEM`
 * `SYSTEM_MESSAGE` can also flush at `step_index === initialNumSteps` (or as a short burst of
 * consecutive `SYSTEM_MESSAGE` entries anchored right after a step `< initialNumSteps`). Looking
 * past those live flushes resolves real turns without accepting stale replays against a finished
 * transcript.
 */
function selectTurnEntry(
  entries: readonly ParsedTranscriptEntry[],
  initialNumSteps?: number,
): TranscriptTail | undefined {
  let idx = entries.length - 1
  while (idx >= 0 && isHookInjectedMessage(entries[idx]!)) idx -= 1
  if (idx < 0) return undefined
  const effective = entries[idx]!
  if (typeof initialNumSteps !== "number" || typeof effective.stepIndex !== "number") {
    return toTranscriptTail(effective)
  }
  if (effective.stepIndex < initialNumSteps) {
    return toTranscriptTail(effective)
  }
  if (effective.type === SYSTEM_MESSAGE_ENTRY && !isHookInjectedMessage(effective)) {
    let runStart = idx
    while (
      runStart > 0 &&
      entries[runStart - 1]!.type === SYSTEM_MESSAGE_ENTRY &&
      !isHookInjectedMessage(entries[runStart - 1]!)
    ) {
      runStart -= 1
    }
    const prev = runStart > 0 ? entries[runStart - 1] : undefined
    const anchoredBeforeTurn =
      effective.stepIndex === initialNumSteps ||
      (prev !== undefined && typeof prev.stepIndex === "number" && prev.stepIndex < initialNumSteps)
    if (anchoredBeforeTurn) return toTranscriptTail(effective)
  }
  return undefined
}

/**
 * The last live entry of the JSONL transcript of Antigravity - undefined when the transcript is
 * missing, unreadable, or already past `initialNumSteps` (a recorded payload replayed against a
 * finished session log): then no mark names the origin. Reads only the tail of the file, so a
 * transcript of many megabytes stays cheap.
 */
export function readTranscriptTail(transcriptPath: string | undefined, initialNumSteps?: number): TranscriptTail | undefined {
  if (!transcriptPath) return undefined
  let fd: number | undefined
  try {
    fd = openSync(transcriptPath, "r")
    const size = fstatSync(fd).size
    if (size === 0) return undefined
    const lines = readTrailingTranscriptLines(fd, size, MAX_TAIL_LINES)
    if (lines.length === 0) return undefined
    const parsedReversed: ParsedTranscriptEntry[] = []
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      let raw: Record<string, unknown>
      try {
        raw = JSON.parse(lines[i]!) as Record<string, unknown>
      } catch {
        // Corrupt or half-written newest line fails safely to unknown; stop scanning on older bad lines.
        if (i === lines.length - 1) return undefined
        break
      }
      if (typeof raw.type !== "string") {
        if (i === lines.length - 1) return undefined
        break
      }
      parsedReversed.push({
        ...(typeof raw.step_index === "number" ? { stepIndex: raw.step_index } : {}),
        type: raw.type,
        ...(typeof raw.source === "string" ? { source: raw.source } : {}),
        ...(typeof raw.content === "string" ? { content: raw.content } : {}),
      })
    }
    if (parsedReversed.length === 0) return undefined
    return selectTurnEntry(parsedReversed.reverse(), initialNumSteps)
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
