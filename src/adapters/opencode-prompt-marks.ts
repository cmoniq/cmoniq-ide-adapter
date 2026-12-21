/**
 * The marks of a prompt of OpenCode and the program that sent it (SRQ-AIA-016, SRQ-AIA-017).
 *
 * The module imports nothing of the interface, so the TUI plugin of OpenCode loads the key of
 * the mark without the rest of ide-adapter.
 */
import type { PromptSender } from "../events.js"
import type { PromptMark, SourcedValue } from "../prompt-event.js"

/**
 * The key of the metadata of an OpenCode prompt that names its origin: the TUI plugin of
 * ide-adapter sets `user` on a typed prompt, a program sets `program` on the prompts it sends.
 */
export const OPENCODE_ORIGIN_KEY = "origin"

/** The key of the metadata under which a program names itself: `{ name, sessionId?, traceId? }`. */
export const OPENCODE_SENDER_KEY = "sender"

/** The key of the metadata that the plugins of the harness set on the prompts they send. */
export const OPENCODE_HARNESS_KEY = "harness"

/**
 * The prefix of session ids created by taskybara's headless `opencode run --session` worker.
 *
 * `opencode run` carries no metadata flag, so the session prefix marks batch-dispatched prompts
 * as `origin: "program"` without requiring changes to OpenCode's CLI (SRQ-AIA-016, SRQ-TKB-015).
 */
export const OPENCODE_TASKYBARA_SESSION_PREFIX = "ses_taskybara-"

/** The marks of an OpenCode prompt: its metadata marks and taskybara's headless batch session prefix. */
export function readMarks(metadata: Record<string, unknown> | undefined, sessionId?: string): PromptMark[] {
  const marks: PromptMark[] = []
  if (metadata) {
    const origin = metadata[OPENCODE_ORIGIN_KEY]
    if (origin === "user" || origin === "program") {
      marks.push({ name: `metadata.${OPENCODE_ORIGIN_KEY}:${origin}`, origin })
    }
    if (readString(metadata, OPENCODE_HARNESS_KEY)) {
      marks.push({ name: `metadata.${OPENCODE_HARNESS_KEY}`, origin: "program" })
    }
  }
  if (sessionId && sessionId.startsWith(OPENCODE_TASKYBARA_SESSION_PREFIX)) {
    marks.push({ name: "session:taskybara", origin: "program" })
  }
  return marks
}

/** The program that names itself in the metadata, harness mark, or taskybara session prefix. */
export function readSender(
  metadata: Record<string, unknown> | undefined,
  sessionId?: string,
): SourcedValue<PromptSender> | undefined {
  if (metadata) {
    const named = asRecord(metadata[OPENCODE_SENDER_KEY])
    const name = named ? readString(named, "name") : undefined
    if (named && name) {
      const senderSessionId = readString(named, "sessionId")
      const traceId = readString(named, "traceId")
      return {
        value: { name, ...(senderSessionId ? { sessionId: senderSessionId } : {}), ...(traceId ? { traceId } : {}) },
        field: `metadata.${OPENCODE_SENDER_KEY}`,
      }
    }
    const harness = readString(metadata, OPENCODE_HARNESS_KEY)
    if (harness) return { value: { name: harness }, field: `metadata.${OPENCODE_HARNESS_KEY}` }
  }
  if (sessionId && sessionId.startsWith(OPENCODE_TASKYBARA_SESSION_PREFIX)) {
    return { value: { name: "taskybara", sessionId }, field: "sessionID" }
  }
  return undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" && value !== "" ? value : undefined
}
