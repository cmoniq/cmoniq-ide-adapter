import { strictEqual } from "node:assert"
import { test } from "node:test"
import type { Adapter } from "../src/adapter.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import type { Action } from "../src/actions.js"
import { dispatchEvent } from "../src/dispatcher.js"
import type { AgenticIde, Event } from "../src/events.js"
import { createInterfaceLogger } from "../src/logging.js"
import type { ActionReport, Tool } from "../src/tool.js"

/**
 * The adapter of every agentic IDE of this version.
 *
 * The list is the one of the interface (`AGENTIC_IDES`), so a new agentic IDE joins the
 * proof of SRQ-AIA-003 by adding its adapter here.
 */
const ADAPTERS: readonly Adapter[] = [
  createOpenCodeAdapter({}),
  createClaudeCodeAdapter(),
  createAntigravityAdapter(),
  createCodexAdapter({}),
]

/**
 * One event of every kind of the interface.
 *
 * The events are made here instead of read from a recording: the proof needs every kind of
 * event for every action of every agentic IDE, and no recording carries all of them.
 */
function eventsOf(ide: AgenticIde): readonly Event[] {
  return [
    { kind: "session.start", ide, sessionId: "ses_1", cwd: "/tmp/work", source: "startup" },
    {
      kind: "prompt",
      ide,
      sessionId: "ses_1",
      prompt: "the question of the developer",
      origin: "user",
      marks: [],
      ideDetails: {},
      sources: {},
    },
    {
      kind: "tool.before",
      ide,
      sessionId: "ses_1",
      tool: "read",
      path: "/tmp/work/a.txt",
      command: "cat a.txt",
      cwd: "/tmp/work",
    },
    {
      kind: "tool.after",
      ide,
      sessionId: "ses_1",
      tool: "read",
      path: "/tmp/work/a.txt",
      command: "cat a.txt",
      result: "the text of the file",
      cwd: "/tmp/work",
    },
    { kind: "compaction.before", ide, sessionId: "ses_1" },
    { kind: "compaction.after", ide, sessionId: "ses_1" },
    { kind: "session.end", ide, sessionId: "ses_1", reason: "the developer closed the session" },
    { kind: "observation", ide, sessionId: "ses_1", hook: "PostInvocation", metrics: {} },
  ]
}

/** One action of every kind of the interface. */
const ACTIONS: readonly Action[] = [
  { kind: "say", text: "the rule of the turn" },
  { kind: "attach", text: "the note on the result of the call" },
  { kind: "refuse", reason: "the path is outside the working tree" },
  { kind: "ask", reason: "confirm the mutation of the issue tracker" },
  { kind: "withdraw", id: "the text", text: "the text that was said" },
  { kind: "inform-compaction", text: "keep the decision of the task" },
  { kind: "trigger-compaction", reason: "context pruning exhausted above ceiling" },
]

/**
 * A tool that asks for one action at every event and keeps what it is told.
 *
 * The tool answers nothing: the actions the agentic IDE cannot carry stay uncarried, so the
 * proof reads only the report.
 */
function askingTool(action: Action, reports: ActionReport[]): Tool {
  return {
    id: "asking-tool",
    observational: true,
    handle: () => [action],
    report: (report) => {
      reports.push(report)
      return []
    },
  }
}

/** A tool that asks for nothing and keeps what it is told. */
function idleTool(reports: ActionReport[]): Tool {
  return {
    id: "idle-tool",
    handle: () => [],
    report: (report) => {
      reports.push(report)
      return []
    },
  }
}

/** Hand one event to the tools of one agentic IDE. */
async function dispatch(
  adapter: Adapter,
  event: Event,
  tools: readonly Tool[],
): Promise<void> {
  await dispatchEvent(
    event,
    tools,
    adapter,
    { event, payload: {} },
    createInterfaceLogger({ console: false }),
  )
}

test("every agentic IDE tells the tool that asked for the action it cannot carry (SRQ-AIA-003)", async () => {
  for (const adapter of ADAPTERS) {
    let uncarried = 0
    for (const event of eventsOf(adapter.ide)) {
      for (const action of ACTIONS) {
        const reason = adapter.cannotCarry(action, event)
        // The agentic IDE carries the action: there is nothing to tell the tool about.
        if (reason === undefined) continue
        uncarried += 1
        const reports: ActionReport[] = []
        await dispatch(adapter, event, [askingTool(action, reports)])

        strictEqual(
          reports.length,
          1,
          `${adapter.ide} tells the tool once about the action ${action.kind} at the event ${event.kind}`,
        )
        strictEqual(
          reports[0].action.kind,
          action.kind,
          `${adapter.ide} names the action ${action.kind} at the event ${event.kind}`,
        )
        strictEqual(
          reports[0].ide,
          adapter.ide,
          `${adapter.ide} names the agentic IDE at the event ${event.kind}`,
        )
        strictEqual(
          reports[0].reason,
          reason,
          `${adapter.ide} names the reason of the action ${action.kind} at the event ${event.kind}`,
        )
      }
    }
    // The proof needs an agentic IDE that cannot carry an action: without one, the row of the
    // requirement would hold for nothing.
    strictEqual(uncarried > 0, true, `${adapter.ide} cannot carry an action of the interface`)
  }
})

test("only the tool that asked for the action is told (SRQ-AIA-003)", async () => {
  const adapter = createClaudeCodeAdapter()
  const event = eventsOf(adapter.ide).find((event) => event.kind === "prompt")
  strictEqual(event !== undefined, true, "the event of a prompt exists")
  const asked: ActionReport[] = []
  const idle: ActionReport[] = []
  const action: Action = { kind: "attach", text: "the note on the result of the call" }

  await dispatch(adapter, event!, [askingTool(action, asked), idleTool(idle)])

  strictEqual(asked.length, 1, "the tool that asked is told")
  strictEqual(idle.length, 0, "the tool that asked nothing is told nothing")
})

test("a tool that asks for an action the agentic IDE can carry is told nothing (SRQ-AIA-003)", async () => {
  for (const adapter of ADAPTERS) {
    const event = eventsOf(adapter.ide).find((event) => event.kind === "prompt")
    strictEqual(event !== undefined, true, "the event of a prompt exists")
    // A text at a prompt is carried by every agentic IDE of this version.
    strictEqual(
      adapter.cannotCarry({ kind: "say", text: "the rule of the turn" }, event!),
      undefined,
      `${adapter.ide} carries the action say at the event prompt`,
    )
    const reports: ActionReport[] = []
    await dispatch(adapter, event!, [askingTool({ kind: "say", text: "the rule of the turn" }, reports)])

    strictEqual(reports.length, 0, `${adapter.ide} tells the tool nothing about a carried action`)
  }
})
