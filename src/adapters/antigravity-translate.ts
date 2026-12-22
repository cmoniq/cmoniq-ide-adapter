import { closeSync, fstatSync, openSync, readSync } from "node:fs"
import type { Translation } from "../adapter.js"
import { observationEvent } from "../events.js"
import { buildPromptEvent, type PromptMark, type SourcedValue } from "../prompt-event.js"
import { normalizeWslPath } from "./wsl-paths.js"

/** The version of the CLI of Antigravity the adapter was written for. */
export const ANTIGRAVITY_VERSION = "1.5.27"

/**
 * Translate the payload of a hook of Antigravity into the event of the interface.
 *
 * Antigravity names the hook in `hookEventName` and the session in `conversationId`. A
 * payload of a shape the adapter does not know drops the event and names the field it did
 * not carry (SRQ-AIA-004).
 */
export function translateAntigravityPayload(payload: unknown): Translation {
  const record = asRecord(payload)
  if (!record) return { ok: false, missingField: "payload" }
  const hook = readString(record, "hookEventName")
  if (!hook) return { ok: false, missingField: "hookEventName" }
  const sessionId = readString(record, "conversationId")
  if (!sessionId) return { ok: false, missingField: "conversationId" }
  switch (hook) {
    case "SessionStart":
      return translateSessionStart(record, sessionId)
    case "PreInvocation":
      return translatePreInvocation(record, sessionId)
    case "PostInvocation":
      // The hook fires after a model call: it is watched and written down, never dispatched
      // to the tools that act on a session (SRQ-AIA-008).
      return {
        ok: true,
        event: observationEvent("antigravity", sessionId, hook, {
          invocation_num: typeof record.invocationNum === "number" ? record.invocationNum : 0,
        }),
      }
    case "PreToolUse":
    case "PostToolUse":
      return translateToolCall(record, sessionId, hook === "PostToolUse")
    case "Stop":
      return translateStop(record, sessionId)
    default:
      return { ok: false, missingField: "hookEventName", detail: hook }
  }
}

/** The session of the agent started: the conversation and the directory it works in. */
function translateSessionStart(
  record: Record<string, unknown>,
  sessionId: string,
): Translation {
  const rawCwd = readString(record, "cwd")
  if (!rawCwd) return { ok: false, missingField: "cwd" }
  return {
    ok: true,
    event: { kind: "session.start", ide: "antigravity", sessionId, cwd: normalizeWslPath(rawCwd) },
  }
}

/** The type of the entry of the transcript that a prompt of the developer leaves. */
const USER_INPUT_ENTRY = "USER_INPUT"

/** The type of the entry of the transcript that holds the message of a wakeup once flushed. */
const SYSTEM_MESSAGE_ENTRY = "SYSTEM_MESSAGE"

/**
 * A prompt of the turn: the input of the developer, or a wakeup of a background task, a timer
 * or a subagent.
 *
 * Both start at `invocationNum` 0 and repeat the last input of the developer. The last entry of
 * the transcript tells them apart - the mark of the prompt: a prompt of the developer flushes
 * `USER_INPUT` before the call of the model, a wakeup runs while the last entry is still the
 * answer of the model (`PLANNER_RESPONSE`) or its own `SYSTEM_MESSAGE` (SRQ-AIA-016).
 */
function translatePreInvocation(
  record: Record<string, unknown>,
  sessionId: string,
): Translation {
  // Antigravity calls the model again for every step of a turn: only the first call of a
  // turn opens a prompt.
  if (record.invocationNum !== 0) return { ok: true, event: null }
  const lastUserInput = readString(record, "lastUserInput")
  if (!lastUserInput) return { ok: false, missingField: "lastUserInput" }
  const initialNumSteps = typeof record.initialNumSteps === "number" ? record.initialNumSteps : undefined
  const rawCwd = readString(record, "cwd")
  const rawTranscript = readString(record, "transcriptPath")
  const normalizedTranscript = rawTranscript ? normalizeWslPath(rawTranscript) : undefined
  const normalizedRecord: Record<string, unknown> = {
    ...record,
    ...(rawCwd ? { cwd: normalizeWslPath(rawCwd) } : {}),
    ...(normalizedTranscript ? { transcriptPath: normalizedTranscript } : {}),
  }
  const tail = readTranscriptTail(normalizedTranscript, initialNumSteps)
  const marks: PromptMark[] = tail
    ? [{ name: `transcript:${tail.type}`, origin: tail.type === USER_INPUT_ENTRY ? "user" : "program" }]
    : []
  return {
    ok: true,
    event: buildPromptEvent({
      ide: "antigravity",
      payload: normalizedRecord,
      sessionId: { value: sessionId, field: "conversationId" },
      prompt: promptOfTurn(tail, lastUserInput),
      paths: { cwd: "cwd", model: "modelName", transcriptPath: "transcriptPath" },
      marks,
    }),
  }
}

/**
 * The text of the prompt: the input of the developer, the message of a flushed wakeup, or the
 * name of a wakeup whose message the transcript does not hold yet - never the repeated input of
 * the developer for a wakeup.
 */
function promptOfTurn(tail: TranscriptTail | undefined, lastUserInput: string): SourcedValue<string> {
  if (!tail || tail.type === USER_INPUT_ENTRY) return { value: lastUserInput, field: "lastUserInput" }
  if (tail.type === SYSTEM_MESSAGE_ENTRY && tail.content) return { value: tail.content, field: "transcript.content" }
  return { value: `wakeup of Antigravity (the transcript ends with ${tail.type})`, field: "transcript.type" }
}

/** The last live entry of the transcript of Antigravity. */
interface TranscriptTail {
  readonly type: string
  readonly content?: string
}

/**
 * The last live entry of the JSONL transcript of Antigravity - undefined when the transcript is
 * missing, unreadable, or already past `initialNumSteps` (a recorded payload replayed against a
 * finished session log): then no mark names the origin. Reads only the tail of the file, so a
 * transcript of many megabytes stays cheap.
 */
function readTranscriptTail(transcriptPath: string | undefined, initialNumSteps?: number): TranscriptTail | undefined {
  if (!transcriptPath) return undefined
  let fd: number | undefined
  try {
    fd = openSync(transcriptPath, "r")
    const size = fstatSync(fd).size
    if (size === 0) return undefined
    let end = size
    while (end > 0) {
      const probe = Buffer.alloc(1)
      readSync(fd, probe, 0, 1, end - 1)
      if (probe[0] !== 0x0a && probe[0] !== 0x0d) break
      end -= 1
    }
    if (end === 0) return undefined
    const maxScan = Math.min(end, 4 * 1024 * 1024)
    let start = end
    let lineStart = -1
    const chunkSize = 65536
    while (end - start < maxScan) {
      const nextStart = Math.max(0, start - chunkSize)
      const buf = Buffer.alloc(start - nextStart)
      readSync(fd, buf, 0, buf.length, nextStart)
      const nl = buf.lastIndexOf(0x0a)
      if (nl !== -1) {
        lineStart = nextStart + nl + 1
        break
      }
      start = nextStart
      if (start === 0) {
        lineStart = 0
        break
      }
    }
    if (lineStart === -1) return undefined
    const lineBuf = Buffer.alloc(end - lineStart)
    readSync(fd, lineBuf, 0, lineBuf.length, lineStart)
    const entry = JSON.parse(lineBuf.toString("utf8")) as Record<string, unknown>
    if (
      typeof initialNumSteps === "number" &&
      typeof entry.step_index === "number" &&
      entry.step_index >= initialNumSteps
    ) {
      return undefined
    }
    if (typeof entry.type !== "string") return undefined
    return { type: entry.type, ...(typeof entry.content === "string" ? { content: entry.content } : {}) }
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * The MCP tool behind Antigravity's generic wrapper.
 *
 * Antigravity sends every MCP call through the one tool `call_mcp_tool` and puts the real
 * server, tool and arguments in its args. Claude Code names the same call
 * `mcp__<server>__<tool>` with the MCP arguments as its input; the tools get that one shape
 * (SRQ-AIA-001), so no tool has to know the wrapper. The arguments sometimes arrive as JSON text.
 */
function unwrapMcpCall(
  name: string,
  args: Record<string, unknown>,
): { tool: string; args: Record<string, unknown> } {
  if (name !== "call_mcp_tool") return { tool: name, args }
  const server = readString(args, "ServerName")
  const inner = readString(args, "ToolName")
  if (!server || !inner) return { tool: name, args }
  let mcpArgs: unknown = args.Arguments
  if (typeof mcpArgs === "string") {
    try {
      mcpArgs = JSON.parse(mcpArgs)
    } catch {
      mcpArgs = undefined
    }
  }
  return { tool: `mcp__${server}__${inner}`, args: asRecord(mcpArgs) ?? {} }
}

/** The agent called a tool - before it runs, or after it answered. */
function translateToolCall(
  record: Record<string, unknown>,
  sessionId: string,
  after: boolean,
): Translation {
  const toolCall = asRecord(record.toolCall)
  if (!toolCall) return { ok: false, missingField: "toolCall" }
  const name = readString(toolCall, "name")
  if (!name) return { ok: false, missingField: "toolCall.name" }
  const { tool, args } = unwrapMcpCall(name, asRecord(toolCall.args) ?? {})
  const rawPath =
    readString(args, "path") ??
    readString(args, "filePath") ??
    readString(args, "Path") ??
    readString(args, "TargetFile")
  const path = rawPath ? normalizeWslPath(rawPath) : undefined
  const command = readString(args, "CommandLine") ?? readString(args, "command")
  const where = { ...(path ? { path } : {}), ...(command ? { command } : {}) }
  const rawCwd = readString(record, "cwd")
  const cwd = rawCwd ? normalizeWslPath(rawCwd) : undefined
  if (!after) {
    return {
      ok: true,
      event: {
        kind: "tool.before",
        ide: "antigravity",
        sessionId,
        tool,
        ...where,
        input: args,
        ...(cwd ? { cwd } : {}),
      },
    }
  }
  // The result of the call is not in the docs of the CLI, but the real payload carries it.
  const result = readString(record, "result") ?? ""
  return {
    ok: true,
    event: {
      kind: "tool.after",
      ide: "antigravity",
      sessionId,
      tool,
      ...where,
      // The arguments of the call: the tool that answers the result of a call knows the call
      // it belongs to (SRQ-AIA-001).
      input: args,
      result,
      ...(cwd ? { cwd } : {}),
    },
  }
}

/** The session of the agent ended: the reason it stopped. */
function translateStop(record: Record<string, unknown>, sessionId: string): Translation {
  const reason = readString(record, "terminationReason")
  if (!reason) return { ok: false, missingField: "terminationReason" }
  return { ok: true, event: { kind: "session.end", ide: "antigravity", sessionId, reason } }
}

/** The record of an unknown value, when it is one. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** A field of a record, when it carries a text. */
function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === "string" && value !== "" ? value : undefined
}
