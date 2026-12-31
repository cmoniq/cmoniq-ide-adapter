import { deepStrictEqual, ok } from "node:assert"
import { test } from "node:test"
import {
  antigravityCannotCarry,
  carryAntigravity,
} from "../src/adapters/antigravity-carry.js"
import { translateAntigravityPayload } from "../src/adapters/antigravity-translate.js"
import { readAntigravityPayload } from "./payloads.js"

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

test("a text is not carried where no call of the model follows (SRQ-AIA-003)", () => {
  const context = contextOf("session-end.json")
  const say = antigravityCannotCarry({ kind: "say", text: "the rule" }, context.event)
  const attach = antigravityCannotCarry({ kind: "attach", text: "the note" }, context.event)
  ok(say?.includes("Antigravity takes a text at"), `the reason names the way of Antigravity: ${say}`)
  ok(attach?.includes("only after the call"), `the reason names the way of Antigravity: ${attach}`)
})
