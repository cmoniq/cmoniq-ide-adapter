import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import {
  antigravityCannotCarry,
  carryAntigravity,
} from "../src/adapters/antigravity-carry.js"
import { translateAntigravityPayload } from "../src/adapters/antigravity-translate.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readAntigravityPayload, readClaudeCodePayload } from "./payloads.js"

/** The event of a recorded payload and the payload itself. */
function contextOf(name: string) {
  const payload = readAntigravityPayload(name)
  const translation = translateAntigravityPayload(payload)
  ok(translation.ok, `the payload ${name} has a known shape`)
  ok(translation.event, `the payload ${name} carries an event`)
  return { event: translation.event, payload }
}

test("a text reaches the agent as an injected system message (SRQ-AIA-002)", () => {
  const context = contextOf("prompt.json")
  const answer = carryAntigravity([{ kind: "say", text: "the rule of the turn" }], context)
  deepStrictEqual(answer, {
    injectSteps: [{ systemMessage: { systemMessage: "the rule of the turn" } }],
  })
})

test("a refusal stops the tool call with its reason (SRQ-AIA-002)", () => {
  const context = contextOf("tool-before.json")
  const answer = carryAntigravity(
    [{ kind: "refuse", reason: "the read is not allowed" }],
    context,
  )
  deepStrictEqual(answer, { decision: "deny", reason: "the read is not allowed" })
})

test("an ask prompts the developer before a tool call (SRQ-AIA-002)", () => {
  const context = contextOf("tool-before.json")
  const answer = carryAntigravity(
    [{ kind: "ask", reason: "confirm external mutation" }],
    context,
  )
  deepStrictEqual(answer, { decision: "ask", reason: "confirm external mutation" })
})

test("a forced ask prompts the developer even when the IDE would carry the call out (SRQ-AIA-020)", () => {
  const context = contextOf("tool-before.json")
  const answer = carryAntigravity(
    [{ kind: "ask", reason: "the approval of the developer", forced: true }],
    context,
  )
  deepStrictEqual(answer, { decision: "force_ask", reason: "the approval of the developer" })
})

test("a text on the result of a tool call is not carried (SRQ-AIA-003)", () => {
  const context = contextOf("tool-after.json")
  const reason = antigravityCannotCarry({ kind: "attach", text: "on the result" }, context.event)
  ok(reason, "Antigravity cannot carry the action")
  ok(
    reason.includes("replaces the result"),
    `the reason names the way of Antigravity: ${reason}`,
  )
  strictEqual(
    carryAntigravity([{ kind: "attach", text: "on the result" }], context),
    undefined,
    "no answer carries the text",
  )
})

test("a withdrawal is not carried (SRQ-AIA-003)", () => {
  const context = contextOf("tool-after.json")
  const reason = antigravityCannotCarry(
    { kind: "withdraw", id: "skill", text: "the skill does not belong here" },
    context.event,
  )
  ok(reason, "Antigravity cannot carry the action")
  ok(reason.includes("keeps every text"), `the reason names the way of Antigravity: ${reason}`)
})

test("the instruction of a compaction is not carried (SRQ-AIA-003)", () => {
  const context = contextOf("tool-after.json")
  const reason = antigravityCannotCarry(
    { kind: "inform-compaction", text: "keep this" },
    context.event,
  )
  ok(reason, "Antigravity cannot carry the action")
  ok(
    reason.includes("no hook of a compaction"),
    `the reason names the way of Antigravity: ${reason}`,
  )
})

test("a text is carried only where Antigravity speaks (SRQ-AIA-002)", async () => {
  const context = contextOf("tool-before.json")
  const reason = antigravityCannotCarry({ kind: "say", text: "the rule" }, context.event)
  ok(reason, "Antigravity cannot carry the action at a tool call")

  // The tool asks for a text in a hook Antigravity cannot speak in: the answer stays empty.
  const tool: Tool = {
    id: "test-tool",
    handle: async () => [{ kind: "say", text: "the rule of the turn" }],
  }
  const result = await runHook({
    adapter: createAntigravityAdapter(),
    tools: [tool],
    payload: context.payload,
  })
  strictEqual(result.answer, undefined, "the answer of a hook that cannot speak is empty")
  strictEqual(result.stdout, "", "Antigravity reads nothing")
})

test("dispatcher passes event capabilities (canSay, supportsContextMarks) to tools", async () => {
  const seen: Array<{ canSay: boolean; supportsContextMarks: boolean } | undefined> = []
  const spyTool: Tool = {
    id: "capability-spy",
    handle: async (_event, context?: { canSay: boolean; supportsContextMarks: boolean }) => {
      seen.push(context)
      return []
    },
  }

  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [spyTool],
    payload: readAntigravityPayload("prompt.json"),
  })
  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [spyTool],
    payload: readAntigravityPayload("tool-before.json"),
  })
  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [spyTool],
    payload: readAntigravityPayload("tool-after.json"),
  })
  await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [spyTool],
    payload: readClaudeCodePayload("prompt.json"),
  })

  deepStrictEqual(seen, [
    { canSay: true, supportsContextMarks: false },
    { canSay: false, supportsContextMarks: false },
    { canSay: false, supportsContextMarks: false },
    { canSay: true, supportsContextMarks: true },
  ])
})
