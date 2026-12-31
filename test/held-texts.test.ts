import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import type { Action } from "../src/actions.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import type { Event } from "../src/events.js"
import type { ToolHandoffOutcome } from "../src/handoff.js"
import { runHook, type HookRunResult } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readAntigravityPayload } from "./payloads.js"

/** What a tool answers at each kind of event. */
type Script = Partial<Record<Event["kind"], readonly Action[]>>

/** The hooks of Antigravity sessions with one tool that answers by a script. */
function antigravityHooks(t: TestContext, script: Script) {
  const stateDir = mkdtempSync(join(tmpdir(), "held-texts-"))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const outcomes: ToolHandoffOutcome[] = []
  const tool: Tool = {
    id: "scripted-tool",
    handle: async (event) => script[event.kind] ?? [],
    onHandoff: (outcome) => {
      outcomes.push(outcome)
    },
  }
  const env = { ...process.env, XDG_STATE_HOME: stateDir }
  const run = (name: string, conversationId = "ses-held"): Promise<HookRunResult> =>
    runHook({
      adapter: createAntigravityAdapter(),
      tools: [tool],
      payload: { ...(readAntigravityPayload(name) as object), conversationId, rootConversationId: conversationId },
      env,
    })
  return { run, outcomes, stateDir }
}

/** The answer of Antigravity that puts the texts into the session. */
function spoken(...texts: string[]) {
  return { injectSteps: texts.map((text) => ({ systemMessage: { systemMessage: text } })) }
}

test("the texts of a tool call reach the session before the next call of the model, in order and once (SRQ-AIA-027)", async (t) => {
  const { run, outcomes } = antigravityHooks(t, {
    "tool.before": [{ kind: "say", text: "the steps of the landing" }],
    "tool.after": [{ kind: "attach", text: "the note on the result" }],
  })

  strictEqual((await run("tool-before.json")).stdout, "", "Antigravity takes no text at a tool call")
  strictEqual((await run("tool-after.json")).stdout, "", "Antigravity takes no text at a tool call")
  deepStrictEqual(
    outcomes.map((outcome) => outcome.actions.map(({ status, boundary }) => ({ status, boundary }))),
    [[{ status: "emitted", boundary: "next-model-call" }], [{ status: "emitted", boundary: "next-model-call" }]],
    "the tool learns that its text waits for the next call of the model",
  )

  const next = await run("prompt-second-invocation.json")
  deepStrictEqual(JSON.parse(next.stdout), spoken("the steps of the landing", "the note on the result"))
  strictEqual((await run("prompt-second-invocation.json")).stdout, "", "a text is spoken once")
})

test("a refusal of a tool call stops the call at once while the text beside it waits (SRQ-AIA-027)", async (t) => {
  const { run } = antigravityHooks(t, {
    "tool.before": [
      { kind: "say", text: "why the call is refused" },
      { kind: "refuse", reason: "the read is not allowed" },
    ],
  })

  deepStrictEqual(JSON.parse((await run("tool-before.json")).stdout), {
    decision: "deny",
    reason: "the read is not allowed",
  })
  deepStrictEqual(
    JSON.parse((await run("prompt-second-invocation.json")).stdout),
    spoken("why the call is refused"),
  )
})

test("a text of an interrupted turn comes with the next prompt, before the texts of that prompt (SRQ-AIA-027)", async (t) => {
  const { run } = antigravityHooks(t, {
    "tool.after": [{ kind: "say", text: "the text of the interrupted turn" }],
    prompt: [{ kind: "say", text: "the rule of the new turn" }],
  })

  await run("tool-after.json")
  deepStrictEqual(
    JSON.parse((await run("prompt.json")).stdout),
    spoken("the text of the interrupted turn", "the rule of the new turn"),
  )
})

test("a text of an interrupted turn comes with the next prompt when no tool answers that prompt (SRQ-AIA-027)", async (t) => {
  const { run } = antigravityHooks(t, { "tool.after": [{ kind: "say", text: "the text of the interrupted turn" }] })

  await run("tool-after.json")
  deepStrictEqual(JSON.parse((await run("prompt.json")).stdout), spoken("the text of the interrupted turn"))
})

test("a text waits for the session of its tool call only (SRQ-AIA-027)", async (t) => {
  const { run } = antigravityHooks(t, { "tool.after": [{ kind: "say", text: "the text of the first session" }] })

  await run("tool-after.json", "ses-first")
  strictEqual((await run("prompt-second-invocation.json", "ses-second")).stdout, "")
  ok((await run("prompt-second-invocation.json", "ses-first")).stdout.includes("the text of the first session"))
})

test("a store that cannot be written loses the text and never the refusal beside it (SRQ-AIA-027)", async (t) => {
  const { run, outcomes, stateDir } = antigravityHooks(t, {
    "tool.before": [
      { kind: "say", text: "why the call is refused" },
      { kind: "refuse", reason: "the read is not allowed" },
    ],
  })
  // A file where the folder of the store belongs.
  writeFileSync(join(stateDir, "ide-adapter"), "")

  deepStrictEqual(JSON.parse((await run("tool-before.json")).stdout), {
    decision: "deny",
    reason: "the read is not allowed",
  })
  deepStrictEqual(outcomes[0]?.actions.map((action) => action.status), ["failed", "emitted"])
  strictEqual((await run("prompt-second-invocation.json")).stdout, "")
})
