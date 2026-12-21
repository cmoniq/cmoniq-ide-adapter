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

/** The marks of an OpenCode prompt: the origin it names, and the mark of a harness plugin. */
export function readMarks(metadata: Record<string, unknown> | undefined): PromptMark[] {
  if (!metadata) return []
  const marks: PromptMark[] = []
  const origin = metadata[OPENCODE_ORIGIN_KEY]
  if (origin === "user" || origin === "program") {
    marks.push({ name: `metadata.${OPENCODE_ORIGIN_KEY}:${origin}`, origin })
  }
  if (readString(metadata, OPENCODE_HARNESS_KEY)) {
    marks.push({ name: `metadata.${OPENCODE_HARNESS_KEY}`, origin: "program" })
  }
  return marks
}

/** The program that names itself in the metadata - or the harness plugin that marked the prompt. */
export function readSender(metadata: Record<string, unknown> | undefined): SourcedValue<PromptSender> | undefined {
  if (!metadata) return undefined
  const named = asRecord(metadata[OPENCODE_SENDER_KEY])
  const name = named ? readString(named, "name") : undefined
  if (named && name) {
    const sessionId = readString(named, "sessionId")
    const traceId = readString(named, "traceId")
    return {
      value: { name, ...(sessionId ? { sessionId } : {}), ...(traceId ? { traceId } : {}) },
      field: `metadata.${OPENCODE_SENDER_KEY}`,
    }
  }
  const harness = readString(metadata, OPENCODE_HARNESS_KEY)
  return harness ? { value: { name: harness }, field: `metadata.${OPENCODE_HARNESS_KEY}` } : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" && value !== "" ? value : undefined
}
