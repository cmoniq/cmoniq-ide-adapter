import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import type { Adapter } from "../src/adapter.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import type { Event } from "../src/events.js"
import { createOpenCodeEventTranslator } from "../src/programs/opencode-events.js"
import { mcpServerOf } from "../src/tool-names.js"
import { readOpenCodePayload } from "./payloads.js"

const adapter = createOpenCodeAdapter({})

/** The fields every event of a kind carries. */
const REQUIRED: Readonly<Record<Event["kind"], readonly string[]>> = {
  "session.start": ["kind", "ide", "sessionId", "cwd"],
  prompt: ["kind", "ide", "sessionId", "prompt", "origin", "marks", "ideDetails", "sources"],
  "tool.before": ["kind", "ide", "sessionId", "tool"],
  "tool.after": ["kind", "ide", "sessionId", "tool", "result"],
  "compaction.before": ["kind", "ide", "sessionId"],
  "compaction.after": ["kind", "ide", "sessionId"],
  "session.end": ["kind", "ide", "sessionId", "reason"],
  observation: ["kind", "ide", "sessionId", "hook", "metrics"],
}

/** The fields an event of a kind may carry - the shape of the interface (SRQ-AIA-001). */
const ALLOWED: Readonly<Record<Event["kind"], readonly string[]>> = {
  "session.start": [...REQUIRED["session.start"], "source"],
  prompt: [...REQUIRED.prompt, "promptId", "files", "metadata", "sender"],
  "tool.before": [...REQUIRED["tool.before"], "path", "command", "input", "promptId", "cwd"],
  "tool.after": [...REQUIRED["tool.after"], "path", "command", "input", "promptId", "cwd"],
  "compaction.before": [...REQUIRED["compaction.before"]],
  "compaction.after": [...REQUIRED["compaction.after"]],
  "session.end": [...REQUIRED["session.end"]],
  observation: [...REQUIRED.observation],
}

/** The body of a recorded payload of OpenCode. */
function bodyOf(name: string): Record<string, unknown> {
  const payload = readOpenCodePayload(name)
  return payload.payload as Record<string, unknown>
}

/** The event of a recorded payload of OpenCode, as the given adapter reads it. */
function eventOf(name: string, source: Adapter = adapter) {
  const translation = source.translate(readOpenCodePayload(name))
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

test("a tool of an MCP server carries the name of the server, as in every other agentic IDE (SRQ-AIA-001)", () => {
  // The namespace is the one that the source of OpenCode 2.6.1 gives to the tools of an MCP server and to
  // some tools of its own; the recorded calls hold none.
  for (const recording of ["request.json", "request-after.json"]) {
    const toolIn = (namespace: string): string => {
      const recorded = readOpenCodePayload(recording)
      const body = bodyOf(recording)
      const info = { ...(body.info as Record<string, unknown>), options: { namespace, codemode: true } }
      const translation = adapter.translate({ ...recorded, payload: { ...body, info } })
      ok(translation.ok && translation.event && "tool" in translation.event)
      return translation.event.tool
    }
    strictEqual(toolIn("redmine-mcp-server"), "mcp__redmine-mcp-server__read_request")
    strictEqual(mcpServerOf(toolIn("redmine-mcp-server")), "redmine-mcp-server")
    for (const own of ["opencode", "opencode.session", "machine", "automation", "browser.tabs", "console_watch"]) {
      strictEqual(toolIn(own), "read_request", own)
      strictEqual(mcpServerOf(toolIn(own)), undefined, own)
    }
  }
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

test("the bus carries the arguments of a call into the event after it (SRQ-AIA-001)", () => {
  // The bus of OpenCode names the arguments of a call when the call starts, so the translator
  // remembers them with the name of the tool until the call ends: the tool that answers the
  // result of a call knows the call it belongs to.
  const bus = createOpenCodeEventTranslator({ cwd: "/tmp/opencode/oc-record" })
  const arguments_ = { path: "/tmp/opencode/oc-record/package.json" }

  const started = bus.translate({
    type: "session.tool.input.started",
    data: { sessionID: "ses_1", id: "call_1", name: "read", arguments: arguments_ },
  })
  ok(started.ok && started.event?.kind === "tool.before")
  deepStrictEqual(started.event.input, arguments_)

  const finished = bus.translate({
    type: "session.tool.success",
    data: { sessionID: "ses_1", id: "call_1", output: "the result" },
  })
  ok(finished.ok && finished.event?.kind === "tool.after")
  deepStrictEqual(finished.event.input, arguments_)
})

test("the events of a tool call of the bus carry the working directory of the session (SRQ-AIA-001)", () => {
  // The bus names no working directory either, so the events of a tool call take the one the
  // translator knows - the directory the session works in.
  const bus = createOpenCodeEventTranslator({ cwd: "/tmp/opencode/oc-record" })

  const started = bus.translate({
    type: "session.tool.input.started",
    data: { sessionID: "ses_1", id: "call_1", name: "read" },
  })
  ok(started.ok && started.event?.kind === "tool.before")
  strictEqual(started.event.cwd, "/tmp/opencode/oc-record")

  const finished = bus.translate({
    type: "session.tool.success",
    data: { sessionID: "ses_1", id: "call_1", output: "the result" },
  })
  ok(finished.ok && finished.event?.kind === "tool.after")
  strictEqual(finished.event.cwd, "/tmp/opencode/oc-record")
})

test("the events of OpenCode carry the fields of their kind and no other (SRQ-AIA-001)", () => {
  // The shape of an event is the shape of the interface: a tool reads the same fields whatever
  // the agentic IDE the session runs in.
  const withCwd = createOpenCodeAdapter({}, { cwd: "/tmp/opencode/oc-record" })
  const events: { kind: Event["kind"]; event: Event }[] = [
    { kind: "prompt", event: eventOf("prompt.json", withCwd) },
    { kind: "tool.before", event: eventOf("read.json", withCwd) },
    { kind: "tool.after", event: eventOf("read-after.json", withCwd) },
    { kind: "tool.before", event: eventOf("request.json", withCwd) },
    { kind: "tool.after", event: eventOf("request-after.json", withCwd) },
    { kind: "compaction.before", event: eventOf("compaction.json", withCwd) },
    { kind: "session.start", event: busEventOf("session-created.json", withCwd) },
    { kind: "session.end", event: busEventOf("session-idle.json", withCwd) },
    { kind: "compaction.after", event: busEventOf("session-compaction-ended.json", withCwd) },
    { kind: "observation", event: busEventOf("session-compaction-started.json", withCwd) },
    { kind: "observation", event: busEventOf("session-model-selected.json", withCwd) },
    { kind: "observation", event: busEventOf("session-tool-failed.json", withCwd) },
  ]
  for (const { kind, event } of events) {
    strictEqual(event.kind, kind, "the event carries the kind it was read for")
    const fields = Object.keys(event)
    for (const field of REQUIRED[kind]) {
      ok(fields.includes(field), `the event of ${kind} carries ${field}`)
    }
    for (const field of fields) {
      ok(ALLOWED[kind].includes(field), `the event of ${kind} carries no field outside its shape`)
    }
  }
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
function busEventOf(name: string, source: Adapter = adapter) {
  const raw = readOpenCodePayload(name)
  const translation = source.translate({ kind: raw.type, payload: raw.data })
  ok(translation.ok, `${name} carries an event`)
  const event = translation.event
  ok(event, `${name} carries an event`)
  return event
}

/** The data of a recorded event of the bus of OpenCode. */
function busDataOf(name: string): Record<string, unknown> {
  return readOpenCodePayload(name).data as Record<string, unknown>
}

test("OpenCode child sessions with distinct parentID carry parentSessionId across session.start, prompt, and session.end and mark program origin (SRQ-AIA-001, SRQ-AIA-016)", () => {
  const childAdapter = createOpenCodeAdapter({}, { cwd: "/tmp/opencode/oc-record" })
  const created = childAdapter.translate({
    kind: "session.created",
    payload: {
      ...busDataOf("session-created.json"),
      sessionID: "ses_child_1",
      parentID: "ses_parent_1",
    },
  })
  ok(created.ok && created.event?.kind === "session.start")
  strictEqual(created.event.parentSessionId, "ses_parent_1")

  const prompt = childAdapter.translate({
    kind: "prompt",
    payload: {
      sessionID: "ses_child_1",
      messageID: "msg_child_1",
      prompt: { text: "inspect docs", files: [] },
    },
  })
  ok(prompt.ok && prompt.event?.kind === "prompt")
  strictEqual(prompt.event.origin, "program")
  deepStrictEqual(prompt.event.marks, ["ide:subagent"])
  strictEqual(prompt.event.parentSessionId, "ses_parent_1")
  deepStrictEqual(prompt.event.sender, { name: "opencode-subagent", sessionId: "ses_parent_1" })

  const idle = childAdapter.translate({
    kind: "session.idle",
    payload: { sessionID: "ses_child_1" },
  })
  ok(idle.ok && idle.event?.kind === "session.end")
  strictEqual(idle.event.parentSessionId, "ses_parent_1")
})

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

test("OpenCode bus events omit absent optional fields instead of setting undefined own properties (SRQ-AIA-001)", () => {
  const translator = createOpenCodeEventTranslator({ cwd: "/tmp/work" })

  const started = translator.translate({
    type: "session.created",
    data: { sessionID: "ses_1" },
  })
  ok(started.ok)
  strictEqual("source" in started.event, false, "absent source must not exist as an own undefined property")

  const toolBefore = translator.translate({
    type: "session.tool.input.started",
    data: { sessionID: "ses_1", id: "call_1", name: "read", path: "/tmp/work/a.ts", arguments: { filePath: "/tmp/work/a.ts" } },
  })
  ok(toolBefore.ok)
  strictEqual("promptId" in toolBefore.event, false, "absent promptId must stay absent")
  strictEqual("command" in toolBefore.event, false, "absent command must stay absent")

  const toolAfter = translator.translate({
    type: "session.tool.success",
    data: { sessionID: "ses_1", id: "call_1", output: "ok" },
  })
  ok(toolAfter.ok)
  strictEqual(toolAfter.event.kind, "tool.after")
  strictEqual(toolAfter.event.path, "/tmp/work/a.ts", "tool.after should carry path remembered from tool.before")
  strictEqual("command" in toolAfter.event, false, "absent command must stay absent on tool.after")
  strictEqual("promptId" in toolAfter.event, false, "absent promptId must stay absent on tool.after")
  for (const [key, value] of Object.entries(toolAfter.event)) {
    ok(value !== undefined, `event field "${key}" must not be an own undefined property`)
  }
})
