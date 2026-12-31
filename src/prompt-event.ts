import type { AgenticIde, FieldSource, PromptEvent, PromptOrigin, PromptSender } from "./events.js"

/**
 * The prompt event of every agentic IDE, built one way (SRQ-AIA-001, SRQ-AIA-016).
 *
 * A translator names where its payload keeps each value; this module reads the values, decides
 * the origin from the marks, keeps every other value of the payload under its own name and
 * notes the source of each field. So the event has the same fields whatever the agentic IDE.
 */

/** A mark found in the payload of a prompt, and the origin that the mark names. */
export interface PromptMark {
  /** The name of the mark, as the WARN line and the event name it: `hook:UserPromptSubmit`. */
  readonly name: string
  readonly origin: "user" | "program"
}

/** A value and the field of the payload it was taken from. */
export interface SourcedValue<Value> {
  readonly value: Value
  /** The field of the payload, dotted for a nested field (`prompt.text`). */
  readonly field: string
}

/** The fields read straight from the payload, under the name ide-adapter gives them. */
const PAYLOAD_FIELDS = ["promptId", "cwd", "model", "permissionMode", "transcriptPath", "files"] as const

/** A field read straight from the payload. */
export type PayloadField = (typeof PAYLOAD_FIELDS)[number]

/** What a translator knows about one prompt of its agentic IDE. */
export interface PromptEventInput {
  readonly ide: AgenticIde
  /** The payload of the hook: the values the event does not name stay in `ideDetails`. */
  readonly payload: Record<string, unknown>
  readonly sessionId: SourcedValue<string>
  readonly prompt: SourcedValue<string>
  /** The dotted path in the payload of each field the agentic IDE carries. */
  readonly paths: Partial<Record<PayloadField, string>>
  readonly marks: readonly PromptMark[]
  readonly sender?: SourcedValue<PromptSender>
  readonly parentSessionId?: SourcedValue<string>
  readonly metadata?: SourcedValue<Record<string, unknown>>
}

/** The origin the marks name: the one origin of every mark, or `unknown` for none or both. */
export function decideOrigin(marks: readonly PromptMark[]): PromptOrigin {
  const origins = new Set(marks.map((mark) => mark.origin))
  const [only] = origins
  return origins.size === 1 && only !== undefined ? only : "unknown"
}

/** The prompt event of a payload. */
export function buildPromptEvent(input: PromptEventInput): PromptEvent {
  const { ide, payload } = input
  const sources: Record<string, FieldSource> = {}
  const taken = new Set<string>()
  const note = (name: string, field: string): void => {
    sources[name] = { ide, field }
    taken.add(field)
  }

  note("sessionId", input.sessionId.field)
  note("prompt", input.prompt.field)

  const fields: Partial<Record<PayloadField, unknown>> = {}
  for (const name of PAYLOAD_FIELDS) {
    const path = input.paths[name]
    if (path === undefined) continue
    const value = readPath(payload, path)
    const fits = name === "files" ? Array.isArray(value) : typeof value === "string" && value !== ""
    if (!fits) continue
    fields[name] = value
    note(name, path)
  }
  if (input.sender) note("sender", input.sender.field)
  if (input.parentSessionId) note("parentSessionId", input.parentSessionId.field)
  if (input.metadata) note("metadata", input.metadata.field)

  const ideDetails = collectDetails(payload, taken)
  for (const name of Object.keys(ideDetails)) sources[`ideDetails.${name}`] = { ide, field: name }

  return {
    kind: "prompt",
    ide,
    sessionId: input.sessionId.value,
    prompt: input.prompt.value,
    origin: decideOrigin(input.marks),
    marks: input.marks.map((mark) => mark.name),
    ...(fields as Partial<Pick<PromptEvent, PayloadField>>),
    ...(input.sender ? { sender: input.sender.value } : {}),
    ...(input.parentSessionId ? { parentSessionId: input.parentSessionId.value } : {}),
    ...(input.metadata ? { metadata: input.metadata.value } : {}),
    ideDetails,
    sources,
  }
}

/** The value at a dotted path of the payload. */
function readPath(record: Record<string, unknown>, path: string): unknown {
  let value: unknown = record
  for (const key of path.split(".")) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
    value = (value as Record<string, unknown>)[key]
  }
  return value
}

/**
 * Every value of the payload no field took, under the name the agentic IDE gives it. An object
 * one of whose values a field took gives its other values as `<object>.<name>`.
 */
function collectDetails(payload: Record<string, unknown>, taken: ReadonlySet<string>): Record<string, unknown> {
  const details: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (taken.has(key) || value === undefined) continue
    const takenInside = [...taken].some((field) => field.startsWith(`${key}.`))
    if (takenInside && value !== null && typeof value === "object" && !Array.isArray(value)) {
      for (const [inner, innerValue] of Object.entries(value as Record<string, unknown>)) {
        const name = `${key}.${inner}`
        if (!taken.has(name) && innerValue !== undefined) details[name] = innerValue
      }
      continue
    }
    details[key] = value
  }
  return details
}
