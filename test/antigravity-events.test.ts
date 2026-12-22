import { deepStrictEqual, ok } from "node:assert"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { translateAntigravityPayload } from "../src/adapters/antigravity-translate.js"
import { readAntigravityPayload } from "./payloads.js"

const adapter = createAntigravityAdapter()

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

test("the adapter names the agentic IDE and its version", () => {
  deepStrictEqual(adapter.ide, "antigravity")
  deepStrictEqual(adapter.version, "1.5.27")
})
