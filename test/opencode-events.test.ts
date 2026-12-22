import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { readOpenCodePayload } from "./payloads.js"

const adapter = createOpenCodeAdapter({})

/** The body of a recorded payload of OpenCode. */
function bodyOf(name: string): Record<string, unknown> {
  const payload = readOpenCodePayload(name)
  return payload.payload as Record<string, unknown>
}

/** The event of a recorded payload of OpenCode. */
function eventOf(name: string) {
  const translation = adapter.translate(readOpenCodePayload(name))
  ok(translation.ok, "the payload carries a known shape")
  const event = translation.event
  ok(event, "the payload carries an event")
  return event
}

test("the prompt of the developer is the event of the interface (SRQ-AIA-001)", () => {
  const body = bodyOf("prompt.json")
  const event = eventOf("prompt.json")

  strictEqual(event.kind, "prompt")
  strictEqual(event.ide, "opencode")
  strictEqual(event.sessionId, body.sessionID)
  strictEqual(event.promptId, body.messageID)
  strictEqual(event.prompt, (body.prompt as Record<string, unknown>).text)
})

test("a tool call before it runs is the event of the interface (SRQ-AIA-001)", () => {
  const body = bodyOf("request.json")
  const event = eventOf("request.json")

  strictEqual(event.kind, "tool.before")
  strictEqual(event.sessionId, body.sessionID)
  strictEqual(event.tool, (body.info as Record<string, unknown>).name)
  strictEqual(event.path, (body.input as Record<string, unknown>).path)
})

test("a tool call after it ran carries the text of its result (SRQ-AIA-001)", () => {
  const body = bodyOf("request-after.json")
  const event = eventOf("request-after.json")

  strictEqual(event.kind, "tool.after")
  strictEqual(event.sessionId, body.sessionID)
  strictEqual(event.tool, (body.info as Record<string, unknown>).name)
  ok(event.result.length > 0, "the result carries its text")
})

test("a tool call carries the arguments of the call before and after it ran (SRQ-AIA-001)", () => {
  // The tool that answers the result of a call knows the call it belongs to: the arguments
  // travel with the event after the call as they travel with the event before it.
  const before = eventOf("request.json")
  const after = eventOf("request-after.json")

  strictEqual(before.kind, "tool.before")
  strictEqual(after.kind, "tool.after")
  deepStrictEqual(before.input, (bodyOf("request.json").input as Record<string, unknown>))
  deepStrictEqual(after.input, (bodyOf("request-after.json").input as Record<string, unknown>))
})

test("the events of a tool call carry the working directory of the session (SRQ-AIA-001)", () => {
  // The payload of the hook of a tool call names no working directory, so the event takes the
  // one the adapter knows - the directory the session works in.
  const withCwd = createOpenCodeAdapter({}, { cwd: "/tmp/opencode/oc-record" })

  const before = withCwd.translate(readOpenCodePayload("request.json"))
  const after = withCwd.translate(readOpenCodePayload("request-after.json"))

  ok(before.ok && before.event?.kind === "tool.before")
  ok(after.ok && after.event?.kind === "tool.after")
  strictEqual(before.event.cwd, "/tmp/opencode/oc-record")
  strictEqual(after.event.cwd, "/tmp/opencode/oc-record")
})

test("the adapter names the agentic IDE and its version", () => {
  strictEqual(adapter.ide, "opencode")
  strictEqual(adapter.version, "2.5.1")
})

/**
 * The event of a recorded event of the bus of OpenCode.
 *
 * The bus of OpenCode V2 carries its fields under `data`; the program of OpenCode hands them
 * to the adapter as the payload of the hook of that event.
 */
function busEventOf(name: string) {
  const raw = readOpenCodePayload(name)
  const translation = adapter.translate({ kind: raw.type, payload: raw.data })
  ok(translation.ok, `${name} carries an event`)
  const event = translation.event
  ok(event, `${name} carries an event`)
  return event
}

/** The data of a recorded event of the bus of OpenCode. */
function busDataOf(name: string): Record<string, unknown> {
  return readOpenCodePayload(name).data as Record<string, unknown>
}

test("the start of a session comes from the data of the bus (SRQ-AIA-002)", () => {
  const data = busDataOf("session-created.json")
  const event = busEventOf("session-created.json")

  strictEqual(event.kind, "session.start")
  strictEqual(event.sessionId, data.sessionID)
  strictEqual(event.cwd, (data.location as Record<string, unknown>).directory)
})

test("the end of a session comes from the data of the bus (SRQ-AIA-002)", () => {
  const event = busEventOf("session-idle.json")

  strictEqual(event.kind, "session.end")
  strictEqual(event.reason, "idle")
})

test("the end of a compaction comes from the data of the bus (SRQ-AIA-002)", () => {
  const data = busDataOf("session-compaction-ended.json")
  const event = busEventOf("session-compaction-ended.json")

  strictEqual(event.kind, "compaction.after")
  strictEqual(event.sessionId, data.sessionID)
})

test("the start of a compaction is an observation, not an event of the session (SRQ-AIA-008)", () => {
  const event = busEventOf("session-compaction-started.json")

  strictEqual(event.kind, "observation")
  strictEqual(event.hook, "session.compaction.started")
  strictEqual(event.metrics.reason, "auto")
})

test("the choice of a model is an observation (SRQ-AIA-008)", () => {
  const event = busEventOf("session-model-selected.json")

  strictEqual(event.kind, "observation")
  strictEqual(event.hook, "session.model.selected")
  strictEqual(event.metrics.model, "openrouter/anthropic/claude-sonnet-5")
})

test("a failed tool call is an observation, not an event of the session (SRQ-AIA-008)", () => {
  const event = busEventOf("session-tool-failed.json")

  strictEqual(event.kind, "observation")
  strictEqual(event.hook, "session.tool.failed")
  strictEqual(event.metrics.error_type, "ToolExecutionError")
})
