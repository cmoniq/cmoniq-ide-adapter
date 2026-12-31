import type { Translation } from "../adapter.js"
import type { Event } from "../events.js"
import { buildPromptEvent } from "../prompt-event.js"
import { readMarks, readSender } from "./opencode-prompt-marks.js"
import { createOpenCodeEventTranslator, type OpenCodeEventTranslator } from "../programs/opencode-events.js"

/** The version of OpenCode the adapter was written for. */
export const OPENCODE_VERSION = "2.5.1"

/**
 * The kinds of the bus of OpenCode the interface reads.
 *
 * The bus of OpenCode V2 carries the payload of an event under `data`; the kinds below name
 * the events of a session and the hooks that are observed (SRQ-AIA-008).
 */
export type OpenCodeBusKind =
  | "session.created"
  | "session.idle"
  | "session.compaction.ended"
  | "session.compaction.started"
  | "session.compaction.failed"
  | "session.model.selected"
  | "session.agent.selected"
  | "session.retry.scheduled"
  | "session.tool.failed"

/** The kinds of payload the plugin of OpenCode hands to the interface. */
export type OpenCodePayloadKind =
  | "prompt"
  | "tool.before"
  | "tool.after"
  | "compaction"
  | OpenCodeBusKind

const BUS_KINDS: ReadonlySet<string> = new Set<OpenCodeBusKind>([
  "session.created",
  "session.idle",
  "session.compaction.ended",
  "session.compaction.started",
  "session.compaction.failed",
  "session.model.selected",
  "session.agent.selected",
  "session.retry.scheduled",
  "session.tool.failed",
])

/** A payload of OpenCode with the hook it came from. */
export interface OpenCodePayload {
  /** The hook of OpenCode the payload came from. */
  readonly kind: OpenCodePayloadKind
  /** The payload OpenCode delivered. */
  readonly payload: unknown
}

/**
 * Translate the payload of OpenCode into the event of the interface.
 *
 * OpenCode names no field that says which hook a payload came from, so the plugin hands the
 * hook's name with it. A payload of an unknown shape drops the event and names the field it
 * did not carry (SRQ-AIA-004).
 *
 * The events of the bus of OpenCode are translated by the translator of the bus, which knows
 * the shape of the payload of OpenCode V2 - the fields under `data` (SRQ-AIA-002).
 */
export function translateOpenCodePayload(
  payload: unknown,
  bus: OpenCodeEventTranslator = createOpenCodeEventTranslator(),
): Translation {
  const envelope = asRecord(payload)
  const kind = envelope ? readString(envelope, "kind") : undefined
  if (!kind) return { ok: false, missingField: "kind" }
  const body = asRecord(envelope?.payload)
  if (!body) return { ok: false, missingField: "payload", detail: kind }
  switch (kind) {
    case "prompt":
      return translatePrompt(body, bus)
    case "tool.before":
      return translateTool(body, false, bus.cwd)
    case "tool.after":
      return translateTool(body, true, bus.cwd)
    case "compaction":
      return translateCompaction(body)
    default:
      if (!BUS_KINDS.has(kind)) return { ok: false, missingField: "kind", detail: kind }
      return translateBus(kind, body, bus)
  }
}

/** An event of the bus of OpenCode: the payload of the bus is the payload of the event. */
function translateBus(
  kind: string,
  body: Record<string, unknown>,
  bus: OpenCodeEventTranslator,
): Translation {
  const translation = bus.translate({ type: kind, data: body })
  if (!translation.ok) {
    return { ok: false, missingField: translation.missingField, detail: translation.detail }
  }
  return { ok: true, event: translation.event }
}

/** A prompt of OpenCode: typed in the TUI or sent by a program, as its metadata marks it. */
function translatePrompt(body: Record<string, unknown>, bus: OpenCodeEventTranslator): Translation {
  const sessionId = readString(body, "sessionID")
  if (!sessionId) return { ok: false, missingField: "sessionID" }
  const text = readString(asRecord(body.prompt) ?? {}, "text")
  if (!text) return { ok: false, missingField: "prompt.text" }
  const metadata = asRecord(body.metadata)
  const rawParentId = readString(body, "parentID")
  const rawParentSessionId = readString(body, "parentSessionID")
  const knownParent = bus.parentSessionOf?.(sessionId)
  const parentValue =
    (rawParentId && rawParentId !== sessionId ? rawParentId : undefined) ??
    (rawParentSessionId && rawParentSessionId !== sessionId ? rawParentSessionId : undefined) ??
    (knownParent && knownParent !== sessionId ? knownParent : undefined)
  const parentField = rawParentId
    ? "parentID"
    : rawParentSessionId
      ? "parentSessionID"
      : "session.created.parentID"
  const marks = readMarks(metadata, sessionId)
  if (parentValue && !marks.some((mark) => mark.origin === "user")) {
    marks.push({ name: "ide:subagent", origin: "program" })
  }
  const sender =
    readSender(metadata, sessionId) ??
    (parentValue
      ? { value: { name: "opencode-subagent", sessionId: parentValue }, field: parentField }
      : undefined)
  return {
    ok: true,
    event: buildPromptEvent({
      ide: "opencode",
      payload: body,
      sessionId: { value: sessionId, field: "sessionID" },
      prompt: { value: text, field: "prompt.text" },
      paths: { promptId: "messageID", files: "prompt.files" },
      marks,
      ...(sender ? { sender } : {}),
      ...(parentValue ? { parentSessionId: { value: parentValue, field: parentField } } : {}),
      ...(metadata ? { metadata: { value: metadata, field: "metadata" } } : {}),
    }),
  }
}

/** The namespaces of OpenCode's own tools; every other namespace is the name of an MCP server. */
const OWN_NAMESPACES: ReadonlySet<string> = new Set(["automation", "browser", "console_watch", "machine", "opencode"])

/**
 * The name of the tool of a call. The tool of an MCP server is `mcp__<server>__<tool>` in every
 * agentic IDE; OpenCode registers it under its bare name and puts the server into the namespace.
 */
function toolNameOf(body: Record<string, unknown>): string | undefined {
  const info = asRecord(body.info) ?? {}
  const name = readString(info, "name") ?? readString(body, "tool")
  const namespace = readString(asRecord(info.options) ?? {}, "namespace")
  if (!name || !namespace || OWN_NAMESPACES.has(namespace.split(".")[0])) return name
  return `mcp__${namespace}__${name}`
}

/**
 * A tool call of OpenCode: before it runs, and after it ran.
 *
 * The payload of the hook of a tool call names no working directory, so the event takes the
 * one the adapter knows - the directory the session works in (SRQ-AIA-001).
 */
function translateTool(body: Record<string, unknown>, after: boolean, cwd?: string): Translation {
  const sessionId = readString(body, "sessionID")
  if (!sessionId) return { ok: false, missingField: "sessionID" }
  const tool = toolNameOf(body)
  if (!tool) return { ok: false, missingField: "tool" }
  const input = asRecord(body.input) ?? {}
  const path = readString(input, "path") ?? readString(input, "filePath")
  const command = readString(input, "command")
  const where = cwd === undefined ? {} : { cwd }
  if (!after) {
    const event: Event = {
      kind: "tool.before",
      ide: "opencode",
      sessionId,
      promptId: readString(body, "messageID"),
      tool,
      path,
      command,
      input,
      ...where,
    }
    return { ok: true, event }
  }
  if (!("result" in body)) return { ok: false, missingField: "result" }
  const event: Event = {
    kind: "tool.after",
    ide: "opencode",
    sessionId,
    promptId: readString(body, "messageID"),
    tool,
    path,
    command,
    // The arguments of the call: the tool that answers the result of a call knows the call
    // it belongs to (SRQ-AIA-001).
    input,
    result: resultText(body.result),
    ...where,
  }
  return { ok: true, event }
}

/** The compaction of OpenCode: the hook runs before the summary is written. */
function translateCompaction(body: Record<string, unknown>): Translation {
  const sessionId = readString(body, "sessionID")
  if (!sessionId) return { ok: false, missingField: "sessionID" }
  const event: Event = { kind: "compaction.before", ide: "opencode", sessionId }
  return { ok: true, event }
}

/**
 * The text of the result of a tool call.
 *
 * OpenCode V2 puts the result of a call into `result`, not into `output`; the model reads
 * the `content` of the result when it holds parts, else its `output`.
 */
export function resultText(result: unknown): string {
  const record = asRecord(result)
  if (!record) return ""
  const content = record.content
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    return content
      .map((part) => readString(asRecord(part) ?? {}, "text") ?? "")
      .filter((text) => text !== "")
      .join("\n")
  }
  const output = asRecord(record.output)
  if (output) {
    const text = readString(output, "content") ?? readString(output, "text")
    if (text) return text
  }
  if (typeof record.output === "string") return record.output
  return ""
}

/** The record of an unknown value, when it is one. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** A field of a record, when it carries a text. */
export function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" && value !== "" ? value : undefined
}
