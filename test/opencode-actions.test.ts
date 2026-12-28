import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import type { Action } from "../src/actions.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readOpenCodePayload } from "./payloads.js"

/** The synthetic messages and permission prompts the adapter sent into the session. */
const spoken: { sessionID: string; text: string }[] = []
const compacted: { sessionID: string }[] = []
const asked: Record<string, unknown>[] = []
const adapter = createOpenCodeAdapter({
  session: {
    synthetic: async (input) => {
      spoken.push(input)
      return {}
    },
    compact: async (input) => {
      compacted.push(input)
      return {}
    },
  },
  permission: {
    assert: async (input) => {
      asked.push(input)
      return {}
    },
  },
})

/** A tool that asks for the same actions at every event. */
function toolReturning(actions: readonly Action[]): Tool {
  return { id: "test-tool", handle: () => actions }
}

/** The answer of OpenCode for the actions, as the plugin of OpenCode applies it. */
async function answerOf(payloadFile: string, actions: readonly Action[]): Promise<unknown> {
  const result = await runHook({
    adapter,
    tools: [toolReturning(actions)],
    payload: readOpenCodePayload(payloadFile),
    logger: createInterfaceLogger({ console: false }),
  })
  return result.answer
}

test("a say reaches the model as a synthetic message of the session (SRQ-AIA-002)", async () => {
  spoken.length = 0
  const answer = (await answerOf("prompt.json", [{ kind: "say", text: "the instruction" }])) as {
    say: string[]
  }

  deepStrictEqual(answer.say, ["the instruction"])
  const body = readOpenCodePayload("prompt.json").payload as Record<string, unknown>
  deepStrictEqual(spoken, [{ sessionID: body.sessionID, text: "the instruction" }])
})

test("an attach rides on the result of the tool call (SRQ-AIA-002)", async () => {
  const answer = (await answerOf("request-after.json", [{ kind: "attach", text: "the note" }])) as {
    result: { content: { type: string; text: string }[] }
  }

  const parts = answer.result.content
  strictEqual(parts.length > 0, true, "the result carries the text")
  strictEqual(parts[parts.length - 1].text, "the note")
})

test("a refuse stops the tool call with its reason (SRQ-AIA-002)", async () => {
  let message = ""
  try {
    await answerOf("request.json", [{ kind: "refuse", reason: "the path is outside the working tree" }])
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  ok(
    message.includes("the path is outside the working tree"),
    `the reason reaches the agent: ${message}`,
  )
})

test("an ask raises a permission request on the OpenCode server (SRQ-AIA-002)", async () => {
  asked.length = 0
  await answerOf("request.json", [
    {
      kind: "ask",
      reason: "confirm external mutation",
      action: "external.write",
      resources: ["target"],
      metadata: { marker: true },
    },
  ])
  strictEqual(asked.length, 1)
  strictEqual(asked[0].action, "external.write")
  deepStrictEqual(asked[0].resources, ["target"])
  deepStrictEqual(asked[0].metadata, { description: "confirm external mutation", marker: true })
})

test("the instruction for the compaction is carried for the summarizer of OpenCode (SRQ-AIA-002)", async () => {
  const answer = (await answerOf("compaction.json", [
    { kind: "inform-compaction", text: "keep the decision of the task" },
  ])) as { system: string[]; result?: unknown }

  deepStrictEqual(answer.system, ["keep the decision of the task"])
  strictEqual(
    answer.result,
    undefined,
    "the summary of the compaction is not written: OpenCode runs its own summarizer",
  )
})

test("every instruction for the compaction is carried for the summarizer (SRQ-AIA-002)", async () => {
  const answer = (await answerOf("compaction.json", [
    { kind: "inform-compaction", text: "keep the decision of the task" },
    { kind: "inform-compaction", text: "keep the landmarks verbatim" },
  ])) as { system: string[] }

  deepStrictEqual(answer.system, [
    "keep the decision of the task",
    "keep the landmarks verbatim",
  ])
})

test("trigger-compaction invokes OpenCode session.compact once per event on prompt (SRQ-AIA-002)", async () => {
  compacted.length = 0
  const answer = (await answerOf("prompt.json", [
    { kind: "trigger-compaction", reason: "pruning exhausted above ceiling" },
    { kind: "trigger-compaction", reason: "second tool also requested compaction" },
  ])) as { compacted?: string[] }

  const body = readOpenCodePayload("prompt.json").payload as Record<string, unknown>
  deepStrictEqual(compacted, [{ sessionID: body.sessionID }])
  deepStrictEqual(answer.compacted, [
    "pruning exhausted above ceiling",
    "second tool also requested compaction",
  ])
})

test("trigger-compaction invokes OpenCode session.compact on tool.after (SRQ-AIA-002)", async () => {
  compacted.length = 0
  const answer = (await answerOf("request-after.json", [
    { kind: "trigger-compaction", reason: "large tool output crossed ceiling" },
  ])) as { compacted?: string[] }

  const body = readOpenCodePayload("request-after.json").payload as Record<string, unknown>
  deepStrictEqual(compacted, [{ sessionID: body.sessionID }])
  deepStrictEqual(answer.compacted, ["large tool output crossed ceiling"])
})

test("trigger-compaction invokes OpenCode session.compact on idle session.end (SRQ-AIA-002)", async () => {
  compacted.length = 0
  const idle = readOpenCodePayload("session-idle.json") as { type: string; data: { sessionID: string } }
  const result = await runHook({
    adapter,
    tools: [toolReturning([{ kind: "trigger-compaction", reason: "idle threshold exceeded" }])],
    payload: { kind: idle.type, payload: idle.data },
    logger: createInterfaceLogger({ console: false }),
  })
  const answer = result.answer as { compacted?: string[] }

  strictEqual(result.event?.kind, "session.end")
  deepStrictEqual(compacted, [{ sessionID: idle.data.sessionID }])
  deepStrictEqual(answer.compacted, ["idle threshold exceeded"])
})

test("trigger-compaction is refused outside prompt, tool.after, and idle session.end (SRQ-AIA-002)", async () => {
  compacted.length = 0
  const reason = adapter.cannotCarry(
    { kind: "trigger-compaction", reason: "too late" },
    { kind: "session.end", ide: "opencode", sessionId: "ses_test", reason: "deleted" },
  )
  ok(reason !== undefined, "non-idle session.end cannot carry trigger-compaction")
  ok(reason.includes("idle session end"), `reason names allowed events: ${reason}`)

  await answerOf("request.json", [{ kind: "trigger-compaction", reason: "not before tool" }])
  deepStrictEqual(compacted, [], "tool.before does not invoke session.compact")
})

test("a withdrawal cannot be carried by OpenCode (SRQ-AIA-003)", () => {
  const reason = adapter.cannotCarry({ kind: "withdraw", id: "the text", text: "the text" }, {
    kind: "prompt",
    origin: "user",
    marks: [],
    ideDetails: {},
    sources: {},
    ide: "opencode",
    sessionId: "ses_test",
    prompt: "hello",
  })

  ok(reason !== undefined, "OpenCode cannot take a text out of the transcript")
  ok(reason.includes("transcript"), `the reason names the transcript: ${reason}`)
})
