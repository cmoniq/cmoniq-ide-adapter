import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import type { Action } from "../src/actions.js"
import { codexCannotCarry, createCodexAdapter, translateCodexPayload } from "../src/adapters/codex.js"
import type { Event } from "../src/events.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readCodexPayload } from "./payloads.js"

const adapter = createCodexAdapter()

/** A tool that asks for the same actions at every event. */
function toolReturning(actions: readonly Action[]): Tool {
  return { id: "test-tool", handle: () => actions }
}

/** The answer Codex takes for the actions, as the hook reads it on stdout. */
async function answerOf(file: string, actions: readonly Action[]): Promise<string> {
  const result = await runHook({
    adapter,
    tools: [toolReturning(actions)],
    payload: readCodexPayload("0.177.4", file),
    logger: createInterfaceLogger({ console: false }),
  })
  return result.stdout
}

/** The event of a recorded payload of the CLI. */
function eventOf(file: string): Event {
  const translation = translateCodexPayload(readCodexPayload("0.177.4", file))
  ok(translation.ok && translation.event, `${file} carries an event`)
  return translation.event
}

test("a say is carried as the context of the hook (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("prompt.json", [{ kind: "say", text: "the instruction" }])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "the instruction" },
  })
})

test("an attach is carried next to the result of the tool call (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("tool-after-bash.json", [{ kind: "attach", text: "the note" }])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "the note" },
  })
})

test("a refuse is carried as the veto of PreToolUse (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("tool-before-bash.json", [{ kind: "refuse", reason: "outside the working tree" }])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "outside the working tree",
    },
  })
})

test("an ask is not carried: Codex fails a hook that answers ask (SRQ-AIA-003)", async () => {
  const reason = codexCannotCarry({ kind: "ask", reason: "confirm" }, eventOf("tool-before-bash.json"))
  ok(reason?.includes("ask"), `the reason names the action: ${reason}`)
  strictEqual(await answerOf("tool-before-bash.json", [{ kind: "ask", reason: "confirm" }]), "")
})

test("Codex takes no instruction for the summary of a compaction (SRQ-AIA-003)", () => {
  const reason = codexCannotCarry({ kind: "inform-compaction", text: "keep it" }, eventOf("compaction-before.json"))
  ok(reason !== undefined, "inform-compaction is not carried")
})

test("a say after the compaction is not carried: PostCompact takes no context (SRQ-AIA-003)", () => {
  ok(codexCannotCarry({ kind: "say", text: "x" }, eventOf("post-compact.json")) !== undefined)
})

test("an event without actions leaves the answer empty", async () => {
  strictEqual(await answerOf("prompt.json", []), "")
})
