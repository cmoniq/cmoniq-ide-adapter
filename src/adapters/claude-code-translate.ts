import type { Adapter, Translation } from "../adapter.js"
import { observationEvent, type PromptEvent } from "../events.js"
import { buildPromptEvent, type PayloadField, type PromptMark } from "../prompt-event.js"
import { readShellCommand } from "./claude-code-shell-command.js"

/** The version of Claude Code the adapter was written for - the version its fixtures were recorded from. */
export const CLAUDE_CODE_VERSION = "2.1.340"

/** The agentic IDE the adapter serves. */
export const CLAUDE_CODE_IDE = "claude-code" as const

/** Where the payload of `UserPromptSubmit` keeps the fields of a prompt. */
const CLAUDE_CODE_PROMPT_PATHS: Partial<Record<PayloadField, string>> = {
  promptId: "prompt_id",
  cwd: "cwd",
  permissionMode: "permission_mode",
  transcriptPath: "transcript_path",
}

/**
 * The hooks of Claude Code that are watched and written down.
 *
 * They never reach the tools that act on a session: an observation is an inspection of the
 * lifecycle of the session (SRQ-AIA-008).
 */
const OBSERVATIONAL_HOOKS: ReadonlySet<string> = new Set([
  "PostCompact",
  "PostModelSwitch",
  "PostToolUseFailure",
  "Stop",
  "StopFailure",
  "SubagentStart",
  "SubagentStop",
])

/**
 * The markers of a landmark/section anchor surviving a compaction summary: recognizes both
 * compact (`SRQ-HRN-101`) and legacy verbose anchor lines.
 */
const COMPACT_SECTION_MARKER = "Informative note to all agents: section "
const COMPACT_LANDMARK_MARKER = "Informative note to all agents: landmark "
const LEGACY_LANDMARK_MARKER = "This is the start of a context section that holds"

/** The pointer of a memory the session can recall: `squirrelevant recall <id>`. */
const RECALL_POINTER = "squirrelevant recall "

/**
 * Envelope tags of Claude Code automated notices delivered via `UserPromptSubmit`.
 *
 * Claude Code delivers background command notifications and cross-session peer messages/idle
 * notices through the same hook as typed prompts; classifying them as `origin: "program"`
 * prevents them from overriding the governing user message or leaking into human four-ears
 * stats (SRQ-AIA-016).
 */
const CLAUDE_TASK_NOTIFICATION_OPEN = "<task-notification>"
const CLAUDE_TASK_NOTIFICATION_CLOSE = "</task-notification>"
const CLAUDE_TASK_NOTIFICATION_TASK_ID = "<task-id>"
const CLAUDE_CROSS_SESSION_MESSAGE_OPEN_RE = /^<cross-session-message(?:\s|>)/
const CLAUDE_CROSS_SESSION_MESSAGE_FROM_RE = /^<cross-session-message\b[^>]*\bfrom=/
const CLAUDE_CROSS_SESSION_MESSAGE_CLOSE = "</cross-session-message>"
const CLAUDE_CROSS_SESSION_IDLE_PREFIX = "[Cross-session idle notice] "
const CLAUDE_CROSS_SESSION_IDLE_MARKER = " is idle now"

function isClaudeTaskNotification(prompt: string): boolean {
  const trimmed = prompt.trimStart()
  if (!trimmed.startsWith(CLAUDE_TASK_NOTIFICATION_OPEN)) return false
  return trimmed.includes(CLAUDE_TASK_NOTIFICATION_CLOSE) || trimmed.includes(CLAUDE_TASK_NOTIFICATION_TASK_ID)
}

function isClaudeCrossSessionMessage(prompt: string): boolean {
  const trimmed = prompt.trimStart()
  if (!CLAUDE_CROSS_SESSION_MESSAGE_OPEN_RE.test(trimmed)) return false
  return trimmed.includes(CLAUDE_CROSS_SESSION_MESSAGE_CLOSE) || CLAUDE_CROSS_SESSION_MESSAGE_FROM_RE.test(trimmed)
}

function isClaudeCrossSessionIdleNotice(prompt: string): boolean {
  const trimmed = prompt.trimStart()
  return trimmed.startsWith(CLAUDE_CROSS_SESSION_IDLE_PREFIX) && trimmed.includes(CLAUDE_CROSS_SESSION_IDLE_MARKER)
}

function classifyClaudeCodePromptMark(prompt: string): PromptMark {
  if (isClaudeTaskNotification(prompt)) return { name: "prompt:task-notification", origin: "program" }
  if (isClaudeCrossSessionMessage(prompt)) return { name: "prompt:cross-session-message", origin: "program" }
  if (isClaudeCrossSessionIdleNotice(prompt)) return { name: "prompt:cross-session-idle-notice", origin: "program" }
  return { name: "hook:UserPromptSubmit", origin: "user" }
}

/**
 * The event of a payload of Claude Code.
 *
 * A payload of an unknown shape names the field it did not carry, so the line that reports
 * it says what is missing (SRQ-AIA-004).
 */
export function translateClaudeCodePayload(payload: unknown): Translation {
  const root = asRecord(payload)
  if (!root) return { ok: false, missingField: "payload" }

  const hook = readString(root, "hook_event_name")
  if (!hook) return { ok: false, missingField: "hook_event_name" }

  const sessionId = readString(root, "session_id")
  if (!sessionId) return { ok: false, missingField: "session_id" }

  switch (hook) {
    case "SessionStart": {
      const source = readString(root, "source")
      if (!source) return { ok: false, missingField: "source" }
      if (source === "compact") {
        return { ok: true, event: { kind: "compaction.after", ide: CLAUDE_CODE_IDE, sessionId } }
      }
      const cwd = readString(root, "cwd")
      if (!cwd) return { ok: false, missingField: "cwd" }
      return {
        ok: true,
        event: { kind: "session.start", ide: CLAUDE_CODE_IDE, sessionId, cwd, source },
      }
    }
    case "UserPromptSubmit": {
      const prompt = readString(root, "prompt")
      if (!prompt) return { ok: false, missingField: "prompt" }
      return {
        ok: true,
        event: buildPromptEvent({
          ide: CLAUDE_CODE_IDE,
          payload: root,
          sessionId: { value: sessionId, field: "session_id" },
          prompt: { value: prompt, field: "prompt" },
          paths: CLAUDE_CODE_PROMPT_PATHS,
          marks: [classifyClaudeCodePromptMark(prompt)],
        }),
      }
    }
    case "PreToolUse": {
      const tool = readString(root, "tool_name")
      if (!tool) return { ok: false, missingField: "tool_name" }
      const input = asRecord(root.tool_input) ?? {}
      const path = readString(input, "file_path") ?? readString(input, "notebook_path") ?? readString(input, "path")
      const command = readString(input, "command")
      const promptId = readString(root, "prompt_id")
      const cwd = readString(root, "cwd")
      const shellCommandPrompt = shellCommandPromptOf(root, sessionId)
      return {
        ok: true,
        event: {
          kind: "tool.before",
          ide: CLAUDE_CODE_IDE,
          sessionId,
          tool,
          ...(path === undefined ? {} : { path }),
          ...(command === undefined ? {} : { command }),
          // The arguments of the call: a tool that judges the call needs them, the query of an
          // MCP search included (SRQ-AIA-001).
          input,
          ...(promptId === undefined ? {} : { promptId }),
          ...(cwd === undefined ? {} : { cwd }),
          ...(shellCommandPrompt === undefined ? {} : { shellCommandPrompt }),
        },
      }
    }
    case "PostToolUse": {
      const tool = readString(root, "tool_name")
      if (!tool) return { ok: false, missingField: "tool_name" }
      if (!("tool_response" in root)) return { ok: false, missingField: "tool_response" }
      const input = asRecord(root.tool_input) ?? {}
      const path = readString(input, "file_path") ?? readString(input, "notebook_path") ?? readString(input, "path")
      const command = readString(input, "command")
      const promptId = readString(root, "prompt_id")
      const cwd = readString(root, "cwd")
      return {
        ok: true,
        event: {
          kind: "tool.after",
          ide: CLAUDE_CODE_IDE,
          sessionId,
          tool,
          ...(path === undefined ? {} : { path }),
          ...(command === undefined ? {} : { command }),
          // The arguments of the call: the tool that answers the result of a call knows the
          // call it belongs to (SRQ-AIA-001).
          input,
          ...(promptId === undefined ? {} : { promptId }),
          ...(cwd === undefined ? {} : { cwd }),
          result: resultText(root.tool_response),
        },
      }
    }
    case "PreCompact": {
      return { ok: true, event: { kind: "compaction.before", ide: CLAUDE_CODE_IDE, sessionId } }
    }
    case "SessionEnd": {
      const reason = readString(root, "reason")
      if (!reason) return { ok: false, missingField: "reason" }
      return { ok: true, event: { kind: "session.end", ide: CLAUDE_CODE_IDE, sessionId, reason } }
    }
    default: {
      if (OBSERVATIONAL_HOOKS.has(hook)) return translateObservation(hook, root, sessionId)
      return {
        ok: false,
        missingField: "hook_event_name",
        detail: `the hook "${hook}" is not one of the hooks the interface uses`,
      }
    }
  }
}

/**
 * The prompt of the command that the developer ran with the `!` prefix and that opened the
 * turn of this tool call. It reads like the line that was typed: `! git status` (SRQ-AIA-016).
 */
function shellCommandPromptOf(root: Record<string, unknown>, sessionId: string): PromptEvent | undefined {
  const promptId = readString(root, "prompt_id")
  const transcriptPath = readString(root, "transcript_path")
  if (!promptId || !transcriptPath) return undefined
  const command = readShellCommand(transcriptPath, promptId)
  if (!command) return undefined
  // The fields of the prompt only: the tool and its input belong to the agent, not to the prompt.
  const payload = Object.fromEntries(
    ["session_id", ...Object.values(CLAUDE_CODE_PROMPT_PATHS)]
      .filter((field) => root[field] !== undefined)
      .map((field) => [field, root[field]]),
  )
  return buildPromptEvent({
    ide: CLAUDE_CODE_IDE,
    payload,
    sessionId: { value: sessionId, field: "session_id" },
    prompt: { value: `! ${command}`, field: "transcript.message.content" },
    paths: CLAUDE_CODE_PROMPT_PATHS,
    marks: [{ name: "transcript:bash-input", origin: "user" }],
  })
}

/**
 * The event of a hook that is only watched.
 *
 * The metrics carry the numbers of the hook - never the text it brings: the summary of a
 * compaction holds the context of a session and would put it into the log (SRQ-AIA-008).
 */
function translateObservation(
  hook: string,
  root: Record<string, unknown>,
  sessionId: string,
): Translation {
  return {
    ok: true,
    event: observationEvent(CLAUDE_CODE_IDE, sessionId, hook, metricsOf(hook, root)),
  }
}

/** The numbers of an observed hook. */
function metricsOf(hook: string, root: Record<string, unknown>): Record<string, string | number> {
  switch (hook) {
    case "PostCompact": {
      const summary = readString(root, "compact_summary") ?? ""
      return {
        trigger: triggerOf(root),
        summary_length: summary.length,
        landmarks:
          countOccurrences(summary, COMPACT_SECTION_MARKER) +
          countOccurrences(summary, COMPACT_LANDMARK_MARKER) +
          countOccurrences(summary, LEGACY_LANDMARK_MARKER),
        recall_pointers: countOccurrences(summary, RECALL_POINTER),
      }
    }
    case "PostModelSwitch":
      return { model: readString(root, "model") ?? "unknown" }
    case "PostToolUseFailure":
      return { tool: readString(root, "tool_name") ?? "unknown" }
    case "Stop":
      return typeof root.stop_hook_active === "boolean"
        ? { stop_hook_active: String(root.stop_hook_active) }
        : {}
    case "SubagentStart":
    case "SubagentStop":
      return {
        agent_type: readString(root, "agent_type") ?? "unknown",
        agent_id: readString(root, "agent_id") ?? "unknown",
      }
    default:
      return {}
  }
}

/**
 * Why the compaction ran.
 *
 * The trigger is a name of a small set; anything else is redacted, so no text of the session
 * reaches the log.
 */
function triggerOf(root: Record<string, unknown>): string {
  const trigger = readString(root, "trigger")
  return trigger === "auto" || trigger === "manual" ? trigger : "unknown"
}

/** How often a text holds a marker. */
function countOccurrences(text: string, marker: string): number {
  let count = 0
  let at = text.indexOf(marker)
  while (at !== -1) {
    count += 1
    at = text.indexOf(marker, at + marker.length)
  }
  return count
}

/** The text of the result of a tool call, whatever shape Claude Code gives it. */
function resultText(response: unknown): string {
  if (typeof response === "string") return response
  // The answer of an MCP call is the list of its content blocks.
  if (Array.isArray(response)) {
    return response
      .map((block) => asRecord(block)?.text)
      .filter((text): text is string => typeof text === "string")
      .join("\n")
  }
  const record = asRecord(response)
  if (!record) return ""
  const file = asRecord(record.file)
  if (file && typeof file.content === "string") return file.content
  if (typeof record.stdout === "string") {
    const stderr = typeof record.stderr === "string" ? record.stderr : ""
    return stderr.length > 0 ? `${record.stdout}\n${stderr}` : record.stdout
  }
  if (typeof record.text === "string") return record.text
  return JSON.stringify(response)
}

/** The record of a value, when the value is an object. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** The string of a field, when the field carries one. */
export function readString(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field]
  return typeof value === "string" && value.length > 0 ? value : undefined
}
