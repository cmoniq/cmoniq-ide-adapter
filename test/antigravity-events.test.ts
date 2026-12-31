import { deepStrictEqual, ok } from "node:assert"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { translateAntigravityPayload } from "../src/adapters/antigravity-translate.js"
import type { Event } from "../src/events.js"
import { readAntigravityPayload } from "./payloads.js"

const adapter = createAntigravityAdapter()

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
  "session.start": [...REQUIRED["session.start"], "parentSessionId"],
  prompt: [...REQUIRED.prompt, "cwd", "model", "transcriptPath", "sender", "parentSessionId"],
  "tool.before": [...REQUIRED["tool.before"], "path", "command", "input", "cwd"],
  "tool.after": [...REQUIRED["tool.after"], "path", "command", "input", "cwd"],
  "compaction.before": [...REQUIRED["compaction.before"]],
  "compaction.after": [...REQUIRED["compaction.after"]],
  "session.end": [...REQUIRED["session.end"], "parentSessionId"],
  observation: [...REQUIRED.observation],
}

/** The event of a recorded payload, or a complaint when the payload has no event. */
function eventOf(name: string) {
  const translation = translateAntigravityPayload(readAntigravityPayload(name))
  ok(translation.ok, `the payload ${name} has a known shape`)
  ok(translation.event, `the payload ${name} carries an event`)
  return translation.event
}

test("the payload of a session start gives the session event (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("session-start.json")
  deepStrictEqual(eventOf("session-start.json"), {
    kind: "session.start",
    ide: "antigravity",
    sessionId: payload.conversationId,
    cwd: payload.cwd,
  })
})

test("the payload of the first invocation gives the prompt event (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("prompt.json")
  const event = eventOf("prompt.json")
  ok(event?.kind === "prompt", "the payload gives a prompt event")
  deepStrictEqual(
    { kind: event.kind, ide: event.ide, sessionId: event.sessionId, prompt: event.prompt, cwd: event.cwd },
    { kind: "prompt", ide: "antigravity", sessionId: payload.conversationId, prompt: payload.lastUserInput, cwd: payload.cwd },
  )
  // The recorded transcript is not on this machine: no mark names the origin (SRQ-AIA-016).
  deepStrictEqual(event.origin, "unknown")
})

test("the payload of a tool call before it runs gives the tool event (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("tool-before.json")
  const toolCall = payload.toolCall as Record<string, unknown>
  const args = toolCall.args as Record<string, unknown>
  deepStrictEqual(eventOf("tool-before.json"), {
    kind: "tool.before",
    ide: "antigravity",
    sessionId: payload.conversationId,
    tool: toolCall.name,
    command: args.CommandLine,
    input: args,
    cwd: payload.cwd,
  })
})

test("the payload of a tool call after it answered gives the tool event with its result (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("tool-after.json")
  const toolCall = payload.toolCall as Record<string, unknown>
  const args = toolCall.args as Record<string, unknown>
  deepStrictEqual(eventOf("tool-after.json"), {
    kind: "tool.after",
    ide: "antigravity",
    sessionId: payload.conversationId,
    tool: toolCall.name,
    command: args.CommandLine,
    // The arguments of the call travel with the event after it (SRQ-AIA-001).
    input: args,
    result: payload.result,
    cwd: payload.cwd,
  })
})

test("an MCP call through call_mcp_tool gives the tool event with the name and arguments of the MCP tool (SRQ-AIA-001)", () => {
  // Antigravity wraps every MCP call in one generic tool; Claude Code names the same call
  // mcp__<server>__<tool> with the arguments of the MCP tool as its input.
  const payload = readAntigravityPayload("tool-before-call-mcp-tool.json")
  deepStrictEqual(eventOf("tool-before-call-mcp-tool.json"), {
    kind: "tool.before",
    ide: "antigravity",
    sessionId: payload.conversationId,
    tool: "mcp__reqcoon__reqcoon_search",
    input: { project: "taskybara", query: "batch" },
    cwd: payload.cwd,
  })
})

test("an MCP call whose arguments arrive as JSON text gives the same tool event (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("tool-before-call-mcp-tool.json")
  const toolCall = payload.toolCall as Record<string, unknown>
  const args = toolCall.args as Record<string, unknown>
  const translation = translateAntigravityPayload({
    ...payload,
    toolCall: { ...toolCall, args: { ...args, Arguments: JSON.stringify(args.Arguments) } },
  })
  ok(translation.ok && translation.event?.kind === "tool.before")
  deepStrictEqual(translation.event.tool, "mcp__reqcoon__reqcoon_search")
  deepStrictEqual(translation.event.input, { project: "taskybara", query: "batch" })
})

test("an MCP call through call_mcp_tool after it answered gives the tool event with the name of the MCP tool (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("tool-before-call-mcp-tool.json")
  const translation = translateAntigravityPayload({ ...payload, hookEventName: "PostToolUse", result: "3 matches" })
  deepStrictEqual(translation.ok && translation.event, {
    kind: "tool.after",
    ide: "antigravity",
    sessionId: payload.conversationId,
    tool: "mcp__reqcoon__reqcoon_search",
    // The arguments of the call travel with the event after it (SRQ-AIA-001).
    input: { project: "taskybara", query: "batch" },
    result: "3 matches",
    cwd: payload.cwd,
  })
})

test("the payload of the end of the session gives the session end event (SRQ-AIA-001)", () => {
  const payload = readAntigravityPayload("session-end.json")
  deepStrictEqual(eventOf("session-end.json"), {
    kind: "session.end",
    ide: "antigravity",
    sessionId: payload.conversationId,
    reason: payload.terminationReason,
  })
})

test("the second invocation of a turn carries no event", () => {
  const translation = translateAntigravityPayload(
    readAntigravityPayload("prompt-second-invocation.json"),
  )
  ok(translation.ok, "the payload has a shape the adapter knows")
  ok(translation.event === null, "the payload carries no event")
})

test("the last entry of the transcript decides the origin of a prompt of the first invocation (SRQ-AIA-016)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ag-wakeup-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const transcriptPath = join(dir, "transcript_full.jsonl")

  // Case 1: PreInvocation fires before Antigravity flushes the SYSTEM_MESSAGE (tail is PLANNER_RESPONSE).
  writeFileSync(
    transcriptPath,
    [
      JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "do 2 now!" }),
      JSON.stringify({ step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Waiting..." }),
    ].join("\n") + "\n",
  )
  const beforeFlush = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 3,
    transcriptPath,
  })
  ok(beforeFlush.ok && beforeFlush.event?.kind === "prompt" && beforeFlush.event.origin === "program", "a PLANNER_RESPONSE tail is a wakeup: origin program")

  // Case 2: PreInvocation fires after SYSTEM_MESSAGE is flushed.
  writeFileSync(
    transcriptPath,
    JSON.stringify({ step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] task finished" }) + "\n",
    { flag: "a" },
  )
  const afterFlush = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 3,
    transcriptPath,
  })
  ok(afterFlush.ok && afterFlush.event?.kind === "prompt" && afterFlush.event.origin === "program", "a SYSTEM_MESSAGE tail is a wakeup: origin program")

  // Case 3: A prompt of the developer follows in the transcript.
  writeFileSync(
    transcriptPath,
    JSON.stringify({ step_index: 3, source: "USER_EXPLICIT", type: "USER_INPUT", content: "next turn" }) + "\n",
    { flag: "a" },
  )
  const realPrompt = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 4,
    transcriptPath,
  })
  ok(realPrompt.ok && realPrompt.event?.kind === "prompt" && realPrompt.event.origin === "user", "a USER_INPUT tail is a typed prompt: origin user")

  // Case 4: A replay against a transcript that has moved past initialNumSteps.
  writeFileSync(
    transcriptPath,
    JSON.stringify({ step_index: 4, source: "MODEL", type: "PLANNER_RESPONSE", content: "Done." }) + "\n",
    { flag: "a" },
  )
  const replayed = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 1,
    transcriptPath,
  })
  ok(replayed.ok && replayed.event?.kind === "prompt" && replayed.event.origin === "unknown", "a transcript past initialNumSteps names no origin: unknown")
})

test("the events of Antigravity carry the fields of their kind and no other (SRQ-AIA-001)", () => {
  // The shape of an event is the shape of the interface: a tool reads the same fields whatever
  // the agentic IDE the session runs in.
  const events: { kind: Event["kind"]; event: Event }[] = [
    { kind: "session.start", event: eventOf("session-start.json") },
    { kind: "prompt", event: eventOf("prompt.json") },
    { kind: "tool.before", event: eventOf("tool-before.json") },
    { kind: "tool.after", event: eventOf("tool-after.json") },
    { kind: "tool.before", event: eventOf("tool-before-call-mcp-tool.json") },
    { kind: "session.end", event: eventOf("session-end.json") },
    { kind: "observation", event: eventOf("post-invocation.json") },
  ]
  for (const { kind, event } of events) {
    ok(event.kind === kind, "the event carries the kind it was read for")
    const fields = Object.keys(event)
    for (const field of REQUIRED[kind]) {
      ok(fields.includes(field), `the event of ${kind} carries ${field}`)
    }
    for (const field of fields) {
      ok(ALLOWED[kind].includes(field), `the event of ${kind} carries no field outside its shape`)
    }
  }
})

test("the payload after an invocation is an observation, not an event of the session (SRQ-AIA-008)", () => {
  const payload = readAntigravityPayload("post-invocation.json")
  deepStrictEqual(eventOf("post-invocation.json"), {
    kind: "observation",
    ide: "antigravity",
    sessionId: payload.conversationId,
    hook: "PostInvocation",
    metrics: { invocation_num: 0 },
  })
})

test("file tool payloads carrying Path or TargetFile populate event.path (SRQ-AIA-001)", () => {
  const base = readAntigravityPayload("tool-before.json")
  const editBefore = translateAntigravityPayload({
    ...base,
    toolCall: { id: "c1", name: "edit_file", args: { Path: "/repo/src/app.ts", Target: "a", Replacement: "b" } },
  })
  ok(editBefore.ok && editBefore.event?.kind === "tool.before")
  deepStrictEqual(editBefore.event.path, "/repo/src/app.ts")

  const writeAfter = translateAntigravityPayload({
    ...readAntigravityPayload("tool-after.json"),
    toolCall: { id: "c2", name: "write_to_file", args: { TargetFile: "/repo/src/new.ts" } },
  })
  ok(writeAfter.ok && writeAfter.event?.kind === "tool.after")
  deepStrictEqual(writeAfter.event.path, "/repo/src/new.ts")
})

test("PreInvocation with empty lastUserInput translates using the transcript tail while missing lastUserInput still drops (SRQ-AIA-004, SRQ-AIA-016)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ag-empty-input-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const wakeupTranscript = join(dir, "wakeup.jsonl")
  writeFileSync(
    wakeupTranscript,
    JSON.stringify({ step_index: 0, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] subagent wakeup" }) + "\n",
  )

  const wakeup = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    lastUserInput: "",
    initialNumSteps: 1,
    transcriptPath: wakeupTranscript,
  })
  ok(wakeup.ok && wakeup.event?.kind === "prompt", "empty lastUserInput on a wakeup must not drop as missing_field")
  deepStrictEqual(wakeup.event.origin, "program")
  deepStrictEqual(wakeup.event.prompt, "[Message] subagent wakeup")

  const userTranscript = join(dir, "user.jsonl")
  writeFileSync(
    userTranscript,
    JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "recovered prompt" }) + "\n",
  )
  const userTurn = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    lastUserInput: "",
    initialNumSteps: 1,
    transcriptPath: userTranscript,
  })
  ok(userTurn.ok && userTurn.event?.kind === "prompt", "empty lastUserInput with USER_INPUT tail translates cleanly")
  deepStrictEqual(userTurn.event.origin, "user")
  deepStrictEqual(userTurn.event.prompt, "recovered prompt")

  const missing = { ...readAntigravityPayload("prompt.json") }
  delete missing.lastUserInput
  const dropped = translateAntigravityPayload(missing)
  deepStrictEqual(dropped, { ok: false, missingField: "lastUserInput" })
})

test("Antigravity subagent payloads where rootConversationId differs from conversationId carry parentSessionId and program origin (SRQ-AIA-001, SRQ-AIA-016)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ag-subagent-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const transcript = join(dir, "subagent.jsonl")
  writeFileSync(
    transcript,
    JSON.stringify({ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "audit docs" }) + "\n",
  )

  const parentId = "5ac4869a-9860-4f49-9fbd-5a1dddfe74ee"
  const childId = "ac229b04-922a-48de-a521-f9ed55b51761"

  const start = translateAntigravityPayload({
    ...readAntigravityPayload("session-start.json"),
    conversationId: childId,
    rootConversationId: parentId,
  })
  ok(start.ok && start.event?.kind === "session.start")
  deepStrictEqual(start.event.parentSessionId, parentId)

  const prompt = translateAntigravityPayload({
    ...readAntigravityPayload("prompt.json"),
    conversationId: childId,
    rootConversationId: parentId,
    lastUserInput: "audit docs",
    transcriptPath: transcript,
  })
  ok(prompt.ok && prompt.event?.kind === "prompt")
  deepStrictEqual(prompt.event.origin, "program")
  deepStrictEqual(prompt.event.marks, ["ide:subagent"])
  deepStrictEqual(prompt.event.parentSessionId, parentId)
  deepStrictEqual(prompt.event.sender, { name: "antigravity-subagent", sessionId: parentId })
  deepStrictEqual(prompt.event.sources.parentSessionId, { ide: "antigravity", field: "rootConversationId" })

  const stop = translateAntigravityPayload({
    ...readAntigravityPayload("session-end.json"),
    conversationId: childId,
    rootConversationId: parentId,
  })
  ok(stop.ok && stop.event?.kind === "session.end")
  deepStrictEqual(stop.event.parentSessionId, parentId)
})

test("the adapter names the agentic IDE and its version", () => {
  deepStrictEqual(adapter.ide, "antigravity")
  deepStrictEqual(adapter.version, "1.5.27")
})
