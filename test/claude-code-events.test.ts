import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import {
  CLAUDE_CODE_IDE,
  CLAUDE_CODE_VERSION,
  translateClaudeCodePayload,
} from "../src/adapters/claude-code.js"
import type { Event } from "../src/events.js"
import { readClaudeCodePayload } from "./payloads.js"

/** The recorded payloads of Claude Code 2.1.340 and the event each of them carries. */
const FIXTURES: readonly { readonly file: string; readonly kind: Event["kind"] }[] = [
  { file: "session-start-startup.json", kind: "session.start" },
  { file: "session-start-resume.json", kind: "session.start" },
  { file: "session-start-clear.json", kind: "session.start" },
  { file: "session-start-compact.json", kind: "compaction.after" },
  { file: "prompt.json", kind: "prompt" },
  { file: "tool-before-read.json", kind: "tool.before" },
  { file: "tool-before-bash.json", kind: "tool.before" },
  { file: "tool-after-read.json", kind: "tool.after" },
  { file: "tool-after-bash.json", kind: "tool.after" },
  { file: "compaction-before.json", kind: "compaction.before" },
  { file: "session-end.json", kind: "session.end" },
  { file: "session-end-clear.json", kind: "session.end" },
  { file: "post-compact.json", kind: "observation" },
  { file: "post-model-switch.json", kind: "observation" },
  { file: "post-tool-use-failure.json", kind: "observation" },
  { file: "stop.json", kind: "observation" },
  { file: "stop-failure.json", kind: "observation" },
  { file: "subagent-start.json", kind: "observation" },
  { file: "subagent-stop.json", kind: "observation" },
]

/** The fields every event of a kind carries. */
const REQUIRED: Readonly<Record<Event["kind"], readonly string[]>> = {
  "session.start": ["kind", "ide", "sessionId", "cwd", "source"],
  prompt: ["kind", "ide", "sessionId", "prompt", "origin", "marks", "ideDetails", "sources"],
  "tool.before": ["kind", "ide", "sessionId", "tool"],
  "tool.after": ["kind", "ide", "sessionId", "tool", "result"],
  "compaction.before": ["kind", "ide", "sessionId"],
  "compaction.after": ["kind", "ide", "sessionId"],
  "session.end": ["kind", "ide", "sessionId", "reason"],
  observation: ["kind", "ide", "sessionId", "hook", "metrics"],
}

/** The fields an event of a kind may carry - the same fields in every agentic IDE (SRQ-AIA-001). */
const ALLOWED: Readonly<Record<Event["kind"], readonly string[]>> = {
  "session.start": [...REQUIRED["session.start"]],
  prompt: [...REQUIRED.prompt, "promptId", "cwd", "permissionMode", "transcriptPath"],
  "tool.before": [...REQUIRED["tool.before"], "path", "command", "input", "promptId", "cwd"],
  "tool.after": [...REQUIRED["tool.after"], "path", "command", "input", "promptId", "cwd"],
  "compaction.before": [...REQUIRED["compaction.before"]],
  "compaction.after": [...REQUIRED["compaction.after"]],
  "session.end": [...REQUIRED["session.end"]],
  observation: [...REQUIRED.observation],
}

test("every recorded payload of Claude Code 2.1.340 gives the event of its hook", () => {
  for (const fixture of FIXTURES) {
    const translation = translateClaudeCodePayload(readClaudeCodePayload(fixture.file))
    ok(translation.ok, `${fixture.file} carries an event`)
    const event = translation.event
    ok(event, "the payload carries an event")
    strictEqual(event.kind, fixture.kind, fixture.file)
    strictEqual(event.ide, CLAUDE_CODE_IDE, fixture.file)
  }
})

test("the events of one kind carry the same fields (SRQ-AIA-001)", () => {
  const fieldsOfKind: Record<string, Set<string>> = {}
  for (const fixture of FIXTURES) {
    const translation = translateClaudeCodePayload(readClaudeCodePayload(fixture.file))
    ok(translation.ok, `${fixture.file} carries an event`)
    const event = translation.event
    ok(event, "the payload carries an event")
    const kind = event.kind
    const fields = Object.keys(event)
    for (const field of REQUIRED[kind]) {
      ok(fields.includes(field), `${fixture.file} carries ${field}`)
    }
    for (const field of fields) {
      ok(
        ALLOWED[kind].includes(field),
        `${fixture.file} carries no field outside the shape of ${kind}`,
      )
    }
    fieldsOfKind[kind] = fieldsOfKind[kind] ?? new Set()
    for (const field of fields) fieldsOfKind[kind].add(field)
  }
  for (const [kind, fields] of Object.entries(fieldsOfKind)) {
    deepStrictEqual(
      [...fields].sort(),
      [...ALLOWED[kind as Event["kind"]]].sort(),
      `the fields of ${kind} are the fields of the interface`,
    )
  }
})

test("the adapter serves the version the payloads were recorded from", () => {
  strictEqual(CLAUDE_CODE_VERSION, "2.1.340")
  strictEqual(CLAUDE_CODE_IDE, "claude-code")
})

test("a tool call carries the arguments of the call, an MCP call included (SRQ-AIA-001)", () => {
  // The recorded Bash call, renamed to the MCP search of reqcoon: Claude Code names an MCP call
  // by its tool name and carries its arguments in `tool_input`, the way it carries every call.
  const arguments_ = { project: "rattorney", query: "batch task" }
  const translation = translateClaudeCodePayload({
    ...readClaudeCodePayload("tool-before-bash.json"),
    tool_name: "mcp__reqcoon__reqcoon_search",
    tool_input: arguments_,
  })
  ok(translation.ok && translation.event?.kind === "tool.before")
  strictEqual(translation.event.tool, "mcp__reqcoon__reqcoon_search")
  deepStrictEqual(translation.event.input, arguments_)
})

test("the event after the call carries the arguments of the call (SRQ-AIA-001)", () => {
  // The tool that answers the result of a call knows the call it belongs to: the arguments
  // travel with the event after the call as they travel with the event before it.
  const arguments_ = { project: "rattorney", query: "batch task" }
  const translation = translateClaudeCodePayload({
    ...readClaudeCodePayload("tool-after-bash.json"),
    tool_name: "mcp__reqcoon__reqcoon_search",
    tool_input: arguments_,
  })
  ok(translation.ok && translation.event?.kind === "tool.after")
  deepStrictEqual(translation.event.input, arguments_)
})

test("the result of an MCP call is the text of its content blocks", () => {
  // Claude Code hands the answer of an MCP call as the list of its content blocks.
  const translation = translateClaudeCodePayload({
    ...readClaudeCodePayload("tool-after-bash.json"),
    tool_name: "mcp__reqcoon__reqcoon_search",
    tool_input: { query: "batch task" },
    tool_response: [
      { type: "text", text: '{"total": 7}' },
      { type: "text", text: "second block" },
    ],
  })
  ok(translation.ok && translation.event?.kind === "tool.after")
  strictEqual(translation.event.result, '{"total": 7}\nsecond block')
})

test("Stop translates to a redacted observation without leaking assistant prose (SRQ-AIA-008)", () => {
  const payload = readClaudeCodePayload("stop.json")
  const translation = translateClaudeCodePayload(payload)
  ok(translation.ok && translation.event?.kind === "observation")
  strictEqual(translation.event.hook, "Stop")
  deepStrictEqual(translation.event.metrics, { stop_hook_active: "false" })
  strictEqual(JSON.stringify(translation.event.metrics).includes("Finished the requested change"), false)
})
