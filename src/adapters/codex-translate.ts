import type { Translation } from "../adapter.js"
import { observationEvent } from "../events.js"
import { buildPromptEvent, type PayloadField } from "../prompt-event.js"
import { asRecord, readString } from "./claude-code-translate.js"

/**
 * The version of Codex the adapter was written for - the version of the CLI its fixtures were
 * recorded from. The ChatGPT desktop app runs Codex too; its payloads (0.178.0-alpha.5) are
 * recorded beside them and give the same events.
 */
export const CODEX_VERSION = "0.177.4"

/** The agentic IDE the adapter serves: the Codex CLI and the ChatGPT desktop app. */
export const CODEX_IDE = "codex" as const

/** Where the payload of `UserPromptSubmit` keeps the fields of a prompt - the turn plays the prompt id. */
const CODEX_PROMPT_PATHS: Partial<Record<PayloadField, string>> = {
  promptId: "turn_id",
  cwd: "cwd",
  model: "model",
  permissionMode: "permission_mode",
  transcriptPath: "transcript_path",
}

/**
 * The hooks of Codex that are watched and written down.
 *
 * They never reach the tools that act on a session (SRQ-AIA-008). PermissionRequest is one of
 * them: the ChatGPT app asks the developer through a tool of its own instead, so the hook is no
 * place every front end of Codex reaches.
 */
const OBSERVATIONAL_HOOKS: ReadonlySet<string> = new Set([
  "PermissionRequest",
  "Stop",
  "Interrupt",
  "SubagentStart",
  "SubagentStop",
])

/** The line of a patch of `apply_patch` that names the file it adds, changes or deletes. */
const PATCH_FILE_LINE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m

/**
 * Prefix of ChatGPT/Codex desktop's app-generated next-message suggestion request.
 *
 * The desktop app sends this prompt through `UserPromptSubmit` even though the user did not
 * type it; classifying it as `origin: "program"` keeps it from opening an unread user record.
 */
const CODEX_APP_GENERATED_SUGGESTION_PREFIX =
  "This is an app-generated request for a suggested next user message."

/**
 * The event of a payload of Codex.
 *
 * A payload of an unknown shape names the field it did not carry, so the line that reports
 * it says what is missing (SRQ-AIA-004).
 */
export function translateCodexPayload(payload: unknown): Translation {
  const root = asRecord(payload)
  if (!root) return { ok: false, missingField: "payload" }

  const hook = readString(root, "hook_event_name")
  if (!hook) return { ok: false, missingField: "hook_event_name" }

  const sessionId = readString(root, "session_id")
  if (!sessionId) return { ok: false, missingField: "session_id" }

  // Codex names the turn of every event inside it; the turn plays the part of the prompt id.
  const promptId = readString(root, "turn_id")
  const cwd = readString(root, "cwd")
  const turnFields = {
    ...(promptId === undefined ? {} : { promptId }),
    ...(cwd === undefined ? {} : { cwd }),
  }

  switch (hook) {
    case "SessionStart": {
      const source = readString(root, "source")
      if (!source) return { ok: false, missingField: "source" }
      // Codex reports the end of a compaction with PostCompact; a session that starts again
      // from the summary is only written down, so the tools see one compaction.after.
      if (source === "compact") {
        return { ok: true, event: observationEvent(CODEX_IDE, sessionId, hook, { source }) }
      }
      if (!cwd) return { ok: false, missingField: "cwd" }
      return { ok: true, event: { kind: "session.start", ide: CODEX_IDE, sessionId, cwd, source } }
    }
    case "UserPromptSubmit": {
      const prompt = readString(root, "prompt")
      if (!prompt) return { ok: false, missingField: "prompt" }
      const isAppSuggestion = prompt.trimStart().startsWith(CODEX_APP_GENERATED_SUGGESTION_PREFIX)
      return {
        ok: true,
        event: buildPromptEvent({
          ide: CODEX_IDE,
          payload: root,
          sessionId: { value: sessionId, field: "session_id" },
          prompt: { value: prompt, field: "prompt" },
          paths: CODEX_PROMPT_PATHS,
          marks: [
            isAppSuggestion
              ? { name: "prompt:app-generated-suggestion", origin: "program" }
              : { name: "hook:UserPromptSubmit", origin: "user" },
          ],
        }),
      }
    }
    case "PreToolUse": {
      const tool = readString(root, "tool_name")
      if (!tool) return { ok: false, missingField: "tool_name" }
      return {
        ok: true,
        event: {
          kind: "tool.before",
          ide: CODEX_IDE,
          sessionId,
          tool,
          ...callFields(tool, root),
          ...argumentsOf(tool, root),
          ...turnFields,
        },
      }
    }
    case "PostToolUse": {
      const tool = readString(root, "tool_name")
      if (!tool) return { ok: false, missingField: "tool_name" }
      if (!("tool_response" in root)) return { ok: false, missingField: "tool_response" }
      return {
        ok: true,
        event: {
          kind: "tool.after",
          ide: CODEX_IDE,
          sessionId,
          tool,
          ...callFields(tool, root),
          // The arguments of the call: the tool that answers the result of a call knows the
          // call it belongs to (SRQ-AIA-001).
          ...argumentsOf(tool, root),
          ...turnFields,
          result: resultText(root.tool_response),
        },
      }
    }
    case "PreCompact":
      return { ok: true, event: { kind: "compaction.before", ide: CODEX_IDE, sessionId } }
    case "PostCompact":
      return { ok: true, event: { kind: "compaction.after", ide: CODEX_IDE, sessionId } }
    case "SessionEnd": {
      const reason = readString(root, "reason")
      if (!reason) return { ok: false, missingField: "reason" }
      return { ok: true, event: { kind: "session.end", ide: CODEX_IDE, sessionId, reason } }
    }
    default: {
      if (OBSERVATIONAL_HOOKS.has(hook)) {
        return { ok: true, event: observationEvent(CODEX_IDE, sessionId, hook, metricsOf(hook, root)) }
      }
      return {
        ok: false,
        missingField: "hook_event_name",
        detail: `the hook "${hook}" is not one of the hooks the interface uses`,
      }
    }
  }
}

/**
 * The path and the command of a tool call.
 *
 * Codex has no tool that reads or writes a file by its path: a read is a `cat` of Bash, and a
 * change is a patch of `apply_patch`, which carries the patch in `command`. The path of a patch
 * is the file it names; the patch itself is no command.
 */
function callFields(tool: string, root: Record<string, unknown>): { path?: string; command?: string } {
  const input = asRecord(root.tool_input) ?? {}
  const command = readString(input, "command")
  if (tool === "apply_patch") {
    const path = command === undefined ? undefined : PATCH_FILE_LINE.exec(command)?.[1]?.trim()
    return path === undefined ? {} : { path }
  }
  return command === undefined ? {} : { command }
}

/**
 * The arguments of a tool call, the query of an MCP search included (SRQ-AIA-001).
 *
 * The arguments travel with the event before the call and with the event after it, so a tool
 * that answers the result of a call knows the call it belongs to. The patch of `apply_patch`
 * is no argument a tool may read: it is named `command`, and a tool reads an argument of that
 * name as a command. Its path is the field the patch hands on.
 */
function argumentsOf(tool: string, root: Record<string, unknown>): { input?: Record<string, unknown> } {
  if (tool === "apply_patch") return {}
  return { input: asRecord(root.tool_input) ?? {} }
}

/** The numbers of an observed hook - never the text it brings (SRQ-AIA-008). */
function metricsOf(hook: string, root: Record<string, unknown>): Record<string, string | number> {
  switch (hook) {
    case "PermissionRequest":
      return { tool: readString(root, "tool_name") ?? "unknown" }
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

/** The text of the result of a tool call: Codex gives the output of the call as one string. */
function resultText(response: unknown): string {
  if (typeof response === "string") return response
  return JSON.stringify(response) ?? ""
}
