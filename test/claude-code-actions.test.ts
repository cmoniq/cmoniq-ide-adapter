import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import type { Action } from "../src/actions.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readClaudeCodePayload } from "./payloads.js"

const adapter = createClaudeCodeAdapter()

/** A tool that asks for the same actions at every event. */
function toolReturning(actions: readonly Action[]): Tool {
  return { id: "test-tool", handle: () => actions }
}

/** The answer Claude Code takes for the actions, as the hook reads it on stdout. */
async function answerOf(payloadFile: string, actions: readonly Action[]): Promise<string> {
  const result = await runHook({
    adapter,
    tools: [toolReturning(actions)],
    payload: readClaudeCodePayload(payloadFile),
    logger: createInterfaceLogger({ console: false }),
  })
  return result.stdout
}

test("a say is carried as the context of the hook (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("prompt.json", [{ kind: "say", text: "the instruction" }])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "the instruction" },
  })
})

test("an attach is carried next to the result of the tool call", async () => {
  const stdout = await answerOf("tool-after-read.json", [{ kind: "attach", text: "the note" }])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "the note" },
  })
})

test("a refuse is carried as the veto of the hook", async () => {
  const stdout = await answerOf("tool-before-read.json", [
    { kind: "refuse", reason: "the path is outside the working tree" },
  ])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "the path is outside the working tree",
    },
  })
})

test("an ask is carried as a permission prompt at PreToolUse (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("tool-before-read.json", [
    { kind: "ask", reason: "confirm external mutation" },
  ])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: "confirm external mutation",
    },
  })
})

test("the forced question is carried as the permission prompt of Claude Code (SRQ-AIA-020)", async () => {
  const stdout = await answerOf("tool-before-read.json", [
    { kind: "ask", reason: "the approval of the developer", forced: true },
  ])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "ask",
      permissionDecisionReason: "the approval of the developer",
    },
  })
})

test("the instruction for the compaction is the stdout of the hook", async () => {
  const stdout = await answerOf("compaction-before.json", [
    { kind: "inform-compaction", text: "keep the decision of the task" },
  ])
  strictEqual(stdout, "keep the decision of the task")
})

test("every instruction for the compaction reaches the summarizer (SRQ-AIA-002)", async () => {
  const stdout = await answerOf("compaction-before.json", [
    { kind: "inform-compaction", text: "keep the decision of the task" },
    { kind: "inform-compaction", text: "keep the landmarks verbatim" },
  ])
  strictEqual(stdout, "keep the decision of the task\n\nkeep the landmarks verbatim")
})

test("the instruction for the compaction stays below the size that Claude Code takes (SRQ-AIA-002)", async () => {
  const long = "k".repeat(6000)
  const stdout = await answerOf("compaction-before.json", [
    { kind: "inform-compaction", text: long },
    { kind: "inform-compaction", text: long },
  ])
  ok(stdout.length <= 10_000, `the instruction stays under 10 000 characters: ${stdout.length}`)
  ok(stdout.startsWith(long), "the instruction is cut, not replaced")
})

test("a say after a compaction is carried as the context of the session", async () => {
  const stdout = await answerOf("session-start-compact.json", [
    { kind: "say", text: "the task goes on" },
  ])
  deepStrictEqual(JSON.parse(stdout), {
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "the task goes on" },
  })
})

test("Claude Code carries no withdrawal: the transcript keeps every text", () => {
  const translation = adapter.translate(readClaudeCodePayload("prompt.json"))
  ok(translation.ok, "the payload carries a known shape")
  const event = translation.event
  ok(event, "the payload carries an event")
  const reason = adapter.cannotCarry({ kind: "withdraw", id: "skill-x", text: "the text" }, event)
  ok(reason !== undefined, "the withdrawal is not carried")
  ok(reason.includes("transcript"), `the reason names the transcript: ${reason}`)
})

test("Claude Code carries no text at the hook before a compaction", () => {
  const translation = adapter.translate(readClaudeCodePayload("compaction-before.json"))
  ok(translation.ok, "the payload carries a known shape")
  const event = translation.event
  ok(event, "the payload carries an event")
  const reason = adapter.cannotCarry({ kind: "say", text: "the instruction" }, event)
  ok(reason !== undefined, "the text is not carried")
})
