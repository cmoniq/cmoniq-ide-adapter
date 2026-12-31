/**
 * The events of the bus of OpenCode, as the events of the interface.
 *
 * OpenCode publishes every event of a session to every plugin; the raw events carry the
 * fields of OpenCode. The translator turns them into the events of the interface, so a tool
 * sees one shape whatever the IDE, and it drops the events it does not know with the reason
 * (SRQ-AIA-004).
 *
 * The knowledge of the raw events of OpenCode lives here, in the part of the interface that
 * knows OpenCode - not in the shared adapter and not in the plugin of the harness.
 *
 * The raw events of the second version carry their fields in `data`; the first version carried
 * them in `properties`.
 */

import { observationEvent, type Event } from "../events.js"

/** The raw event of the bus of OpenCode. */
export interface OpenCodeRawEvent {
  readonly type: string
  readonly data?: unknown
}

/** The outcome of the translation of a raw event. */
export type OpenCodeEventTranslation =
  | { readonly ok: true; readonly event: Event }
  | { readonly ok: false; readonly missingField: string; readonly detail?: string }

/** How the translator is set up. */
export interface OpenCodeEventTranslatorOptions {
  /** The directory the session works in - the field of the event of the start of a session. */
  readonly cwd?: string
}

/** The translator of the raw events of OpenCode. */
export interface OpenCodeEventTranslator {
  /** The directory the session works in - the adapter knows it, the payload of a tool call does not. */
  readonly cwd?: string
  /** Known distinct parent session id recorded on `session.created`, if this session is a child subagent. */
  readonly parentSessionOf?: (sessionId: string) => string | undefined
  translate(raw: OpenCodeRawEvent): OpenCodeEventTranslation
}

// The calls that are running. A call that never ends (a build, a download) must not let the
// map grow without a bound.
const MAX_TRACKED_CALLS = 512

// The types of the bus that carry an event of the interface. Every other type is an
// observation of the lifecycle of a session.
const BUS_TYPES = new Set([
  "session.created",
  "session.deleted",
  "session.idle",
  "session.compaction.ended",
  "session.compaction.started",
  "session.compaction.failed",
  "session.model.selected",
  "session.agent.selected",
  "session.retry.scheduled",
  "session.tool.input.started",
  "session.tool.success",
  "session.tool.failed",
])

// Known OpenCode V2 bus events outside the session lifecycle (catalog/config updates, MCP/plugin
// status, workspace shutdown) — recognized and intentionally ignored without dropped-event WARNs.
const IGNORED_BUS_TYPES = new Set([
  "agent.updated",
  "artifact.updated",
  "command.updated",
  "integration.updated",
  "location.shutdown",
  "mcp.resources.changed",
  "mcp.status.changed",
  "model.updated",
  "models-dev.refreshed",
  "plugin.updated",
  "provider.updated",
  "reference.updated",
  "skill.updated",
  "vcs.branch.updated",
  "websearch.updated",
])

/** Whether a raw OpenCode bus event type is a known non-session event ignored without WARN noise. */
export function isIgnoredOpenCodeBusEvent(type: string): boolean {
  return IGNORED_BUS_TYPES.has(type)
}

/**
 * A call of a tool that is running: the name of its tool and the arguments it was made with.
 *
 * The bus names them when the call starts; the events that follow carry the id of the call
 * alone, so the translator remembers them until the call ends.
 */
interface RunningCall {
  readonly tool: string
  readonly input: Record<string, unknown>
  readonly path?: string
  readonly command?: string
}

/**
 * The translator of the raw events of OpenCode.
 *
 * The translator remembers the name of the tool and the arguments of every call that is
 * running: the event that starts a call names them, the events that follow carry the id of the
 * call alone.
 */
export function createOpenCodeEventTranslator(
  options: OpenCodeEventTranslatorOptions = {},
): OpenCodeEventTranslator {
  const calls = new Map<string, RunningCall>()
  const parentSessions = new Map<string, string>()

  return {
    cwd: options.cwd,
    parentSessionOf(sessionId: string): string | undefined {
      return parentSessions.get(sessionId)
    },
    translate(raw: OpenCodeRawEvent): OpenCodeEventTranslation {
      if (!BUS_TYPES.has(raw.type)) {
        return { ok: false, missingField: "kind", detail: raw.type }
      }
      const data = asRecord(raw.data)
      const sessionId = readString(data, "sessionID")
      if (!sessionId) return { ok: false, missingField: "sessionId", detail: raw.type }

      switch (raw.type) {
        case "session.created": {
          const cwd = options.cwd ?? directoryOf(data)
          const source = readString(data, "source")
          const parentSessionId = distinctParentSessionId(data, sessionId)
          if (parentSessionId) rememberParentSession(parentSessions, sessionId, parentSessionId)
          return {
            ok: true,
            event: {
              kind: "session.start",
              ide: "opencode",
              sessionId,
              cwd,
              ...(source === undefined ? {} : { source }),
              ...(parentSessionId === undefined ? {} : { parentSessionId }),
            },
          }
        }

        case "session.deleted": {
          const parentSessionId = distinctParentSessionId(data, sessionId) ?? parentSessions.get(sessionId)
          parentSessions.delete(sessionId)
          return {
            ok: true,
            event: {
              kind: "session.end",
              ide: "opencode",
              sessionId,
              reason: "deleted",
              ...(parentSessionId === undefined ? {} : { parentSessionId }),
            },
          }
        }

        case "session.idle": {
          const parentSessionId = distinctParentSessionId(data, sessionId) ?? parentSessions.get(sessionId)
          return {
            ok: true,
            event: {
              kind: "session.end",
              ide: "opencode",
              sessionId,
              reason: "idle",
              ...(parentSessionId === undefined ? {} : { parentSessionId }),
            },
          }
        }

        case "session.compaction.ended":
          return { ok: true, event: { kind: "compaction.after", ide: "opencode", sessionId } }

        case "session.compaction.started":
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              reason: reasonOf(data),
            }),
          }

        case "session.compaction.failed":
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              reason: reasonOf(data),
              error_type: errorTypeOf(data),
            }),
          }

        case "session.model.selected":
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              model: modelOf(data, "model"),
              previous_model: modelOf(data, "previous"),
            }),
          }

        case "session.agent.selected":
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              agent: readString(data, "agent") ?? "unknown",
              previous_agent: readString(asRecord(data.previous) ?? {}, "agent") ?? "none",
            }),
          }

        case "session.retry.scheduled":
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              attempt: typeof data.attempt === "number" ? data.attempt : 0,
              error_type: errorTypeOf(data),
            }),
          }

        case "session.tool.input.started": {
          const callId = readString(data, "id")
          const tool = readString(data, "name")
          if (!tool) return { ok: false, missingField: "tool", detail: raw.type }
          // The arguments of the call are the ones the bus names here; an empty set of them is
          // what the bus names when it names none (SRQ-AIA-001).
          const input = readRecord(data, "arguments") ?? readRecord(data, "input") ?? {}
          const promptId = readPromptId(data)
          const path = readString(data, "path")
          const command = readString(data, "command")
          const cwd = options.cwd ?? directoryOf(data)
          if (callId) rememberCall(calls, callId, tool, input, path, command)
          return {
            ok: true,
            event: {
              kind: "tool.before",
              ide: "opencode",
              sessionId,
              ...(promptId === undefined ? {} : { promptId }),
              tool,
              ...(path === undefined ? {} : { path }),
              ...(command === undefined ? {} : { command }),
              input,
              ...(cwd === undefined ? {} : { cwd }),
            },
          }
        }

        case "session.tool.success": {
          const callId = readString(data, "id")
          const call = callId ? calls.get(callId) : undefined
          const tool = call?.tool
          if (!tool) return { ok: false, missingField: "tool", detail: raw.type }
          // The bus names the arguments of a call when the call starts, so the event after the
          // call takes them from there (SRQ-AIA-001).
          const input = call?.input ?? {}
          const promptId = readPromptId(data)
          const path = readString(data, "path") ?? call?.path
          const command = readString(data, "command") ?? call?.command
          const cwd = options.cwd ?? directoryOf(data)
          if (callId) calls.delete(callId)
          return {
            ok: true,
            event: {
              kind: "tool.after",
              ide: "opencode",
              sessionId,
              ...(promptId === undefined ? {} : { promptId }),
              tool,
              ...(path === undefined ? {} : { path }),
              ...(command === undefined ? {} : { command }),
              input,
              // The working directory of the session: the payload of the bus names none, so the
              // event takes the one the adapter knows (SRQ-AIA-001).
              ...(cwd === undefined ? {} : { cwd }),
              result: readString(data, "output") ?? readString(data, "result") ?? readString(data, "text") ?? "",
            },
          }
        }

        case "session.tool.failed": {
          // A call that failed is observed, not dispatched: the failure of a tool call is
          // written into the log of the lifecycle, and the tools of a session are not
          // called for it (SRQ-AIA-008).
          const callId = readString(data, "id")
          const tool = callId ? calls.get(callId)?.tool : undefined
          if (callId) calls.delete(callId)
          return {
            ok: true,
            event: observationEvent("opencode", sessionId, raw.type, {
              tool: tool ?? "unknown",
              error_type: errorTypeOf(data),
            }),
          }
        }

        default: {
          return { ok: false, missingField: "kind", detail: raw.type }
        }
      }
    },
  }
}

// rememberCall - the name of the tool of a call and the arguments it was made with, with a
// bound on the map of the calls that are running.
function rememberCall(
  calls: Map<string, RunningCall>,
  callId: string,
  tool: string,
  input: Record<string, unknown>,
  path?: string,
  command?: string,
): void {
  calls.set(callId, {
    tool,
    input,
    ...(path === undefined ? {} : { path }),
    ...(command === undefined ? {} : { command }),
  })
  if (calls.size > MAX_TRACKED_CALLS) {
    const oldest = calls.keys().next().value
    if (oldest !== undefined) calls.delete(oldest)
  }
}

// rememberParentSession - bounded tracking of child subagent sessions seen on `session.created`.
function rememberParentSession(
  parentSessions: Map<string, string>,
  sessionId: string,
  parentSessionId: string,
): void {
  parentSessions.set(sessionId, parentSessionId)
  if (parentSessions.size > MAX_TRACKED_CALLS) {
    const oldest = parentSessions.keys().next().value
    if (oldest !== undefined) parentSessions.delete(oldest)
  }
}

// distinctParentSessionId - OpenCode child session parentage (`parentID` / `parentSessionID`), distinct from `sessionID`.
function distinctParentSessionId(data: Record<string, unknown>, sessionId: string): string | undefined {
  const parent = readString(data, "parentID") ?? readString(data, "parentSessionID")
  return parent && parent !== sessionId ? parent : undefined
}

// directoryOf - the directory the session works in. OpenCode V2 names it under `location`.
function directoryOf(data: Record<string, unknown>): string {
  const location = asRecord(data.location)
  return readString(location ?? {}, "directory") ?? readString(data, "cwd") ?? ""
}

// reasonOf - why a compaction runs. The reason is a name of a small set, never free text.
function reasonOf(data: Record<string, unknown>): string {
  const reason = readString(data, "reason")
  return reason === "auto" || reason === "manual" ? reason : "unknown"
}

// errorTypeOf - the kind of a failure, without its message: the message would put the
// content of a session into the log.
function errorTypeOf(data: Record<string, unknown>): string {
  const error = asRecord(data.error)
  return readString(error ?? {}, "type") ?? "unknown"
}

// modelOf - the model of a field, as `provider/model`.
function modelOf(data: Record<string, unknown>, field: string): string {
  const model = asRecord(data[field])
  if (!model) return "none"
  const id = readString(model, "id")
  const provider = readString(model, "providerID")
  if (!id) return "none"
  return provider ? `${provider}/${id}` : id
}

// readPromptId - the turn the event belongs to, when OpenCode names it.
function readPromptId(data: Record<string, unknown>): string | undefined {
  return readString(data, "messageID") ?? readString(data, "promptID")
}

// asRecord - the payload of an event as a record, whatever it is.
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {}
}

// readString - a field of the payload, when it is a string.
function readString(data: Record<string, unknown>, field: string): string | undefined {
  const value = data[field]
  return typeof value === "string" && value.length > 0 ? value : undefined
}

// readRecord - a field of the payload, when it is a record.
function readRecord(data: Record<string, unknown>, field: string): Record<string, unknown> | undefined {
  const value = data[field]
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}
