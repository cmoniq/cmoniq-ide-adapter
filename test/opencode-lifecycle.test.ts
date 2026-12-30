import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createInterfaceLogger } from "../src/logging.js"
import { createOpenCodeProgram, type OpenCodeProgramContext } from "../src/programs/opencode.js"
import { createLifecycleEventsTool } from "../src/tools/lifecycle-events-logging.js"

/** An event of the bus of OpenCode, in the shape the server sends it. */
interface RawEvent {
  readonly type: string
  readonly data?: unknown
  readonly id?: string
}

/** The program of OpenCode, with the events of the bus it reads. */
function programWith(events: RawEvent[], logPath: string, console: string[]) {
  const ctx = {
    session: { hook: () => {}, synthetic: async () => {} },
    tool: { hook: () => {} },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          for (const event of events) yield event
        },
      }),
    },
    location: { directory: "/tmp/project" },
  } as unknown as OpenCodeProgramContext

  const logger = createInterfaceLogger({
    consoleStream: {
      write: (chunk: string) => {
        console.push(chunk)
        return true
      },
    },
  })
  const tool = createLifecycleEventsTool({ logPath, activityPath: null })
  return createOpenCodeProgram(ctx, { tools: [tool], logger })
}

/** The lines of the log of the lifecycle events, once the program has written them. */
async function linesOf(logPath: string, expected: number): Promise<string[]> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (existsSync(logPath)) {
      const lines = readFileSync(logPath, "utf8").split("\n").filter(Boolean)
      if (lines.length >= expected) return lines
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean) : []
}

test("the program writes the lines of the lifecycle events of OpenCode V2", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-lifecycle-"))
  const logPath = join(dir, "lifecycle.log")
  const console: string[] = []
  let stop: (() => void) | undefined
  try {
    stop = await programWith(
      [
        { type: "session.created", data: { sessionID: "s1" }, id: "line_1" },
        { type: "session.tool.input.started", data: { sessionID: "s2", id: "call_1", name: "shell" }, id: "line_2" },
        { type: "session.tool.success", data: { sessionID: "s2", id: "call_1" }, id: "line_3" },
        { type: "session.deleted", data: { sessionID: "s1" }, id: "line_4" },
        { type: "session.idle", data: { sessionID: "s1" }, id: "line_5" },
        { type: "session.model.selected", data: { sessionID: "s1", model: "gpt-5" }, id: "line_6" },
        { type: "session.compaction.ended", data: { sessionID: "s1" }, id: "line_7" },
      ],
      logPath,
      console,
    )

    const lines = await linesOf(logPath, 7)

    // The same lines the plugin of the harness writes: the kind of the event, the IDE it
    // comes from and the session it belongs to.
    ok(
      lines.some((l) => l.includes("kind=session.start") && l.includes("ide=opencode") && l.includes("session_id=s1")),
      `expected a line for the start of the session, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=tool.before") && l.includes("tool=shell") && l.includes("session_id=s2")),
      `expected a line for the tool call, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=tool.after") && l.includes("tool=shell") && l.includes("session_id=s2")),
      `expected a line for the result of the tool call, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=session.end") && l.includes("reason=deleted") && l.includes("session_id=s1")),
      `expected a line for the end of the session, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=session.end") && l.includes("reason=idle") && l.includes("session_id=s1")),
      `expected a line for the idle session, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=observation") && l.includes("hook=session.model.selected")),
      `expected a line for the observation, got: ${lines.join("|")}`,
    )
    ok(
      lines.some((l) => l.includes("kind=compaction.after") && l.includes("session_id=s1")),
      `expected a line for the end of the compaction, got: ${lines.join("|")}`,
    )
    strictEqual(lines.length, 7, "one line per event of the bus")
  } finally {
    stop?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an event of an unknown shape is named once, in the log of the server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-lifecycle-"))
  const logPath = join(dir, "lifecycle.log")
  const console: string[] = []
  let stop: (() => void) | undefined
  try {
    stop = await programWith(
      [
        { type: "session.unknown", data: { sessionID: "s1" }, id: "drop_1" },
        { type: "session.unknown", data: { sessionID: "s1" }, id: "drop_2" },
        { type: "session.created", data: {}, id: "drop_3" },
      ],
      logPath,
      console,
    )

    await new Promise((resolve) => setTimeout(resolve, 100))

    // The events of an unknown shape never reach the log of the lifecycle events.
    const lines = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean) : []
    deepStrictEqual(lines, [])

    const warnings = console.join("")
    ok(
      warnings.includes("missing_field=kind") && warnings.includes("session.unknown"),
      `expected the dropped event to be named, got: ${warnings}`,
    )
    ok(
      warnings.includes("missing_field=sessionId"),
      `expected the event without a session to be named, got: ${warnings}`,
    )
    strictEqual(
      warnings.split("missing_field=kind").length - 1,
      1,
      "the same drop is named once, not once per event",
    )
  } finally {
    stop?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("known non-session OpenCode V2 bus events are ignored without WARN noise", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-lifecycle-"))
  const logPath = join(dir, "lifecycle.log")
  const console: string[] = []
  let stop: (() => void) | undefined
  try {
    const nonSessionTypes = [
      "agent.updated",
      "artifact.updated",
      "command.updated",
      "integration.updated",
      "location.shutdown",
      "mcp.resources.changed",
      "mcp.status.changed",
      "model.updated",
      "models-dev.refreshed",
      "plugin.updated",
      "provider.updated",
      "reference.updated",
      "skill.updated",
      "vcs.branch.updated",
      "websearch.updated",
    ]
    stop = await programWith(
      nonSessionTypes.map((type, idx) => ({ type, data: {}, id: `non_session_${idx}` })),
      logPath,
      console,
    )

    await new Promise((resolve) => setTimeout(resolve, 100))

    const lines = existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean) : []
    deepStrictEqual(lines, [])
    const warnings = console.join("")
    strictEqual(warnings.includes("an event of OpenCode was dropped"), false, `unexpected drop warnings: ${warnings}`)
  } finally {
    stop?.()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the events of the bus are written down once, even with several locations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-lifecycle-"))
  const first = join(dir, "first.log")
  const second = join(dir, "second.log")
  const console: string[] = []
  let stopFirst: (() => void) | undefined
  let stopSecond: (() => void) | undefined
  try {
    const events: RawEvent[] = [
      { type: "session.created", data: { sessionID: "s1" }, id: "once_1" },
      { type: "session.idle", data: { sessionID: "s1" }, id: "once_2" },
    ]
    stopFirst = await programWith(events, first, console)
    stopSecond = await programWith(events, second, console)

    await linesOf(first, 2)
    await new Promise((resolve) => setTimeout(resolve, 50))

    const firstLines = existsSync(first) ? readFileSync(first, "utf8").split("\n").filter(Boolean) : []
    const secondLines = existsSync(second) ? readFileSync(second, "utf8").split("\n").filter(Boolean) : []
    strictEqual(firstLines.length, 2, "the first location writes the events down")
    strictEqual(secondLines.length, 0, "the second location writes them down no more")
  } finally {
    stopFirst?.()
    stopSecond?.()
    rmSync(dir, { recursive: true, force: true })
  }
})
