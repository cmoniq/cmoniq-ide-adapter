import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { dispatchEvent } from "../src/dispatcher.js"
import { createInterfaceLogger } from "../src/logging.js"
import type { ActionReport, Tool } from "../src/tool.js"
import { readClaudeCodePayload } from "./payloads.js"

test("the tool is told the action and the agentic IDE it cannot carry (SRQ-AIA-003)", async () => {
  const reports: ActionReport[] = []
  const tool: Tool = {
    id: "withdrawing-tool",
    handle: (event) =>
      event.kind === "prompt"
        ? [{ kind: "withdraw", id: "skill-x", text: "the text of the skill" }]
        : [],
    report: (report) => {
      reports.push(report)
      return [{ kind: "say", text: 'the skill "skill-x" stopped belonging to this session' }]
    },
  }
  const adapter = createClaudeCodeAdapter()
  const payload = readClaudeCodePayload("prompt.json")
  const translation = adapter.translate(payload)
  ok(translation.ok, "the payload carries an event")
  const event = translation.event
  ok(event, "the payload carries an event")

  const result = await dispatchEvent(
    event,
    [tool],
    adapter,
    { event: event, payload },
    createInterfaceLogger({ console: false }),
  )

  strictEqual(reports.length, 1, "the tool is told once")
  strictEqual(reports[0].action.kind, "withdraw", "the report names the action")
  strictEqual(reports[0].ide, "claude-code", "the report names the agentic IDE")
  ok(reports[0].reason.includes("transcript"), `the reason names the transcript: ${reports[0].reason}`)

  strictEqual(result.uncarried.length, 1, "the action is not carried")
  strictEqual(result.uncarried[0].action.kind, "withdraw")
  strictEqual(result.uncarried[0].tool, "withdrawing-tool")

  deepStrictEqual(result.answer, {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: 'the skill "skill-x" stopped belonging to this session',
    },
  })
})

test("a tool that cannot answer hears the report without an answer of its own", async () => {
  const reports: ActionReport[] = []
  const tool: Tool = {
    id: "silent-tool",
    handle: () => [{ kind: "withdraw", id: "skill-x", text: "the text of the skill" }],
    report: (report) => {
      reports.push(report)
      return []
    },
  }
  const adapter = createClaudeCodeAdapter()
  const payload = readClaudeCodePayload("prompt.json")
  const translation = adapter.translate(payload)
  ok(translation.ok)
  const event = translation.event
  ok(event, "the payload carries an event")

  const result = await dispatchEvent(
    event,
    [tool],
    adapter,
    { event: event, payload },
    createInterfaceLogger({ console: false }),
  )

  strictEqual(reports.length, 1, "the tool is told once")
  strictEqual(result.answer, undefined, "Claude Code carries nothing")
  strictEqual(result.uncarried[0].action.kind, "withdraw")
})
