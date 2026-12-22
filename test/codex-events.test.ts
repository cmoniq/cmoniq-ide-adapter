import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { CODEX_IDE, CODEX_VERSION, translateCodexPayload } from "../src/adapters/codex.js"
import type { Event } from "../src/events.js"
import { CODEX_PAYLOAD_VERSIONS, readCodexPayload } from "./payloads.js"

type CodexVersion = (typeof CODEX_PAYLOAD_VERSIONS)[number]

/**
 * The recorded payloads of Codex and the event each of them carries: the CLI (0.177.4) and the
 * ChatGPT desktop app (0.178.0-alpha.5). The model requests are left out - the slot wires no
 * hook for them.
 */
const FIXTURES: readonly { readonly version: CodexVersion; readonly file: string; readonly kind: Event["kind"] }[] = [
  { version: "0.177.4", file: "session-start-startup.json", kind: "session.start" },
  { version: "0.177.4", file: "prompt.json", kind: "prompt" },
  { version: "0.177.4", file: "tool-before-bash.json", kind: "tool.before" },
  { version: "0.177.4", file: "tool-after-bash.json", kind: "tool.after" },
  { version: "0.177.4", file: "compaction-before.json", kind: "compaction.before" },
  { version: "0.177.4", file: "post-compact.json", kind: "compaction.after" },
  { version: "0.177.4", file: "session-end.json", kind: "session.end" },
  { version: "0.177.4", file: "permission-request-bash.json", kind: "observation" },
  { version: "0.177.4", file: "stop.json", kind: "observation" },
  { version: "0.177.4", file: "interrupt.json", kind: "observation" },
  { version: "0.178.0-alpha.5", file: "session-start-startup.json", kind: "session.start" },
  { version: "0.178.0-alpha.5", file: "prompt.json", kind: "prompt" },
  { version: "0.178.0-alpha.5", file: "tool-before-bash.json", kind: "tool.before" },
  { version: "0.178.0-alpha.5", file: "tool-after-bash.json", kind: "tool.after" },
  { version: "0.178.0-alpha.5", file: "tool-before-apply-patch.json", kind: "tool.before" },
  { version: "0.178.0-alpha.5", file: "tool-after-apply-patch.json", kind: "tool.after" },
  { version: "0.178.0-alpha.5", file: "tool-before-request-user-input.json", kind: "tool.before" },
  { version: "0.178.0-alpha.5", file: "tool-after-request-user-input.json", kind: "tool.after" },
  { version: "0.178.0-alpha.5", file: "stop.json", kind: "observation" },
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

/** The fields an event of a kind may carry - the same fields as in Claude Code (SRQ-AIA-001). */
const ALLOWED: Readonly<Record<Event["kind"], readonly string[]>> = {
  "session.start": [...REQUIRED["session.start"]],
  prompt: [...REQUIRED.prompt, "promptId", "cwd", "model", "permissionMode", "transcriptPath"],
  "tool.before": [...REQUIRED["tool.before"], "path", "command", "input", "promptId", "cwd"],
  "tool.after": [...REQUIRED["tool.after"], "path", "command", "input", "promptId", "cwd"],
  "compaction.before": [...REQUIRED["compaction.before"]],
  "compaction.after": [...REQUIRED["compaction.after"]],
  "session.end": [...REQUIRED["session.end"]],
  observation: [...REQUIRED.observation],
}

/** The event of a fixture; the test fails when the payload carries none. */
function eventOf(version: CodexVersion, file: string): Event {
  const translation = translateCodexPayload(readCodexPayload(version, file))
  ok(translation.ok, `${version}/${file} carries an event`)
  ok(translation.event, `${version}/${file} carries an event`)
  return translation.event
}

test("every recorded payload of Codex gives the event of its hook (SRQ-AIA-001)", () => {
  for (const fixture of FIXTURES) {
    const event = eventOf(fixture.version, fixture.file)
    strictEqual(event.kind, fixture.kind, `${fixture.version}/${fixture.file}`)
    strictEqual(event.ide, CODEX_IDE, `${fixture.version}/${fixture.file}`)
  }
})

test("the events of Codex carry the fields of their kind and no other (SRQ-AIA-001)", () => {
  for (const fixture of FIXTURES) {
    const event = eventOf(fixture.version, fixture.file)
    const fields = Object.keys(event)
    for (const field of REQUIRED[event.kind]) {
      ok(fields.includes(field), `${fixture.version}/${fixture.file} carries ${field}`)
    }
    for (const field of fields) {
      ok(ALLOWED[event.kind].includes(field), `${fixture.version}/${fixture.file} carries no field outside ${event.kind}`)
    }
  }
})

test("a Bash call carries its command, the turn and the working directory", () => {
  const event = eventOf("0.177.4", "tool-before-bash.json")
  ok(event.kind === "tool.before")
  deepStrictEqual(
    { tool: event.tool, command: event.command, hasPromptId: event.promptId !== undefined, cwd: event.cwd },
    { tool: "Bash", command: "cat README.md", hasPromptId: true, cwd: "/tmp/codex-capture" },
  )
})

test("a patch carries the file it changes as its path, not as a command", () => {
  const event = eventOf("0.178.0-alpha.5", "tool-before-apply-patch.json")
  ok(event.kind === "tool.before")
  strictEqual(event.tool, "apply_patch")
  strictEqual(event.path, "/tmp/codex-capture/test.txt")
  strictEqual(event.command, undefined)
  // The patch is the argument of the call, under the name `command`: it is no command and no
  // argument a tool reads as one.
  strictEqual(event.input, undefined)
})

test("a tool call carries the arguments of the call, an MCP call included (SRQ-AIA-001)", () => {
  // The recorded Bash call, renamed to the MCP search of reqcoon: Codex names an MCP call
  // mcp__<server>__<tool> and carries its arguments in `tool_input`, the way it carries every call.
  const arguments_ = { project: "rattorney", query: "batch task" }
  const translation = translateCodexPayload({
    ...readCodexPayload("0.178.0-alpha.5", "tool-before-bash.json"),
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
  const translation = translateCodexPayload({
    ...readCodexPayload("0.178.0-alpha.5", "tool-after-bash.json"),
    tool_name: "mcp__reqcoon__reqcoon_search",
    tool_input: arguments_,
  })
  ok(translation.ok && translation.event?.kind === "tool.after")
  deepStrictEqual(translation.event.input, arguments_)
})

test("the result of a tool call is the output Codex gives", () => {
  const event = eventOf("0.177.4", "tool-after-bash.json")
  ok(event.kind === "tool.after")
  strictEqual(event.result, "hello\n")
})

test("a permission request is written down with its tool only (SRQ-AIA-008)", () => {
  const event = eventOf("0.177.4", "permission-request-bash.json")
  ok(event.kind === "observation")
  deepStrictEqual({ hook: event.hook, metrics: event.metrics }, { hook: "PermissionRequest", metrics: { tool: "Bash" } })
})

test("the adapter serves the version the payloads were recorded from", () => {
  strictEqual(CODEX_VERSION, "0.177.4")
  strictEqual(CODEX_IDE, "codex")
})
