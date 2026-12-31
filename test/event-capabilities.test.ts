import { deepStrictEqual } from "node:assert"
import { test } from "node:test"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { runHook } from "../src/runner.js"
import type { Tool, ToolEventContext } from "../src/tool.js"
import {
  readAntigravityPayload,
  readClaudeCodePayload,
  readCodexPayload,
  readOpenCodePayload,
} from "./payloads.js"

/** The capabilities every tool of the dispatched event was handed. */
function capabilitySpy(seen: Array<ToolEventContext | undefined>): Tool {
  return {
    id: "capability-spy",
    handle: async (_event, context?: ToolEventContext) => {
      seen.push(context)
      return []
    },
  }
}

test("every agentic IDE tells the tool what it can carry at the event (SRQ-AIA-003)", async () => {
  const seen: Array<ToolEventContext | undefined> = []
  const spy = capabilitySpy(seen)

  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [spy],
    payload: readAntigravityPayload("prompt.json"),
  })
  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [spy],
    payload: readAntigravityPayload("tool-before.json"),
  })
  await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [spy],
    payload: readClaudeCodePayload("prompt.json"),
  })
  await runHook({
    adapter: createCodexAdapter(),
    tools: [spy],
    payload: readCodexPayload("0.177.4", "prompt.json"),
  })
  await runHook({
    adapter: createOpenCodeAdapter({}),
    tools: [spy],
    payload: readOpenCodePayload("prompt.json"),
  })

  deepStrictEqual(seen, [
    // Antigravity takes a text at a prompt and at a tool call, and it reads the text of a tool as it is.
    { canSay: true, supportsContextMarks: false, reportsHandoff: true },
    { canSay: true, supportsContextMarks: false, reportsHandoff: true },
    // Claude Code takes a text into the session, and it reads the markers of the pruner.
    { canSay: true, supportsContextMarks: true, reportsHandoff: true },
    // Codex takes a text into the session, and it reads the text of a tool as it is.
    { canSay: true, supportsContextMarks: false, reportsHandoff: true },
    // OpenCode speaks a text into the session, and it reads the markers of the pruner.
    { canSay: true, supportsContextMarks: true, reportsHandoff: true },
  ])
})
