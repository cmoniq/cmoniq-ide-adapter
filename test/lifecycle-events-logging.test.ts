import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { currentContext } from "@cmoniq/cmoniq-logging"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { runHook } from "../src/runner.js"
import {
  createLifecycleEventsTool,
  lifecycleEventsLogPath,
  rotateLifecycleEventsLog,
  type LifecycleEventsOptions,
} from "../src/tools/lifecycle-events-logging.js"
import { createOpenCodeEventTranslator } from "../src/programs/opencode-events.js"
import { rotateServerLog } from "../src/programs/opencode-server-log.js"
import { readCodexPayload } from "./payloads.js"
import type { Event } from "../src/events.js"

/** A folder of its own for every test, so the tests never touch the log of the machine. */
function scratchFolder(): string {
  return mkdtempSync(join(tmpdir(), "lifecycle-events-"))
}

test("the tool writes one line per event and names the IDE the event comes from", () => {
  const folder = scratchFolder()
  const logPath = join(folder, "lifecycle-events.log")
  const tool = createLifecycleEventsTool({ logPath, activityPath: null })

  const events: Event[] = [
    { kind: "session.start", ide: "opencode", sessionId: "ses_1", cwd: "/work" },
    {
      kind: "tool.before",
      ide: "claude-code",
      sessionId: "ses_2",
      tool: "shell",
      path: "/work/file.txt",
      command: "ls -l",
    },
    { kind: "prompt", ide: "antigravity", sessionId: "ses_3", prompt: "the task", origin: "user", marks: [], ideDetails: {}, sources: {} },
  ]
  for (const event of events) {
    deepStrictEqual(tool.handle(event), [])
  }

  const lines = readFileSync(logPath, "utf8").trim().split("\n")
  deepStrictEqual(lines.length, 3)
  ok(lines[0].includes("ide=opencode kind=session.start session_id=ses_1"), lines[0])
  ok(lines[1].includes("ide=claude-code kind=tool.before session_id=ses_2 tool=shell"), lines[1])
  ok(lines[1].includes("path=/work/file.txt command=ls -l"), lines[1])
  ok(lines[2].includes("ide=antigravity kind=prompt session_id=ses_3"), lines[2])
})

test("the events of Codex reach the log of the lifecycle (SRQ-AIA-007)", async () => {
  const folder = scratchFolder()
  const logPath = join(folder, "lifecycle-events.log")
  const tool = createLifecycleEventsTool({ logPath, activityPath: null })

  // The payload of Codex 0.177.4 that was recorded before a call of the Bash tool.
  const before = readCodexPayload("0.177.4", "tool-before-bash.json")
  const after = readCodexPayload("0.177.4", "tool-after-bash.json")

  const adapter = createCodexAdapter()
  for (const payload of [before, after]) {
    const translation = adapter.translate(payload)
    ok(translation.ok, "the payload of Codex carries an event")
    ok(translation.event, "the payload of Codex carries an event")
    deepStrictEqual(tool.handle(translation.event), [])
  }

  const lines = readFileSync(logPath, "utf8").trim().split("\n")
  deepStrictEqual(lines.length, 2)
  ok(lines[0].includes("ide=codex kind=tool.before"), lines[0])
  ok(lines[0].includes("session_id="), lines[0])
  ok(lines[1].includes("ide=codex kind=tool.after"), lines[1])

  // The same events reach the log through the runner, as the hook of Codex writes them.
  const runnerLog = join(folder, "runner.log")
  const runnerTool = createLifecycleEventsTool({ logPath: runnerLog, activityPath: null })
  await runHook({
    adapter,
    tools: [runnerTool],
    payload: before,
    // The registry of the machine does not decide what this test writes into its own log.
    env: { CMONIQ_TOOLS_FILE: join(folder, "cmoniq-tools.json") } as NodeJS.ProcessEnv,
  })
  const runnerLine = readFileSync(runnerLog, "utf8").trim()
  ok(runnerLine.includes("ide=codex kind=tool.before"), runnerLine)
})

test("an observation is written down with its hook and its numbers (SRQ-AIA-008)", () => {
  const folder = scratchFolder()
  const logPath = join(folder, "lifecycle-events.log")
  const tool = createLifecycleEventsTool({ logPath, activityPath: null })

  deepStrictEqual(
    tool.handle({
      kind: "observation",
      ide: "claude-code",
      sessionId: "ses_4",
      hook: "PostCompact",
      metrics: { trigger: "auto", summary_length: 42, landmarks: 2, recall_pointers: 1 },
    }),
    [],
  )

  const line = readFileSync(logPath, "utf8").trim()
  ok(line.includes("ide=claude-code kind=observation session_id=ses_4"), line)
  ok(line.includes("hook=PostCompact"), line)
  ok(line.includes("trigger=auto"), line)
  ok(line.includes("summary_length=42"), line)
  ok(line.includes("landmarks=2"), line)
  ok(line.includes("recall_pointers=1"), line)
})

test("the tool of the log of the lifecycle is an observational one (SRQ-AIA-008)", () => {
  const folder = scratchFolder()
  const tool = createLifecycleEventsTool({ logPath: join(folder, "lifecycle-events.log"), activityPath: null })

  strictEqual(tool.observational, true, "the tool only watches the lifecycle")
})

test("the log of the interface lives in the state directory of the user", () => {
  const path = lifecycleEventsLogPath({ XDG_STATE_HOME: "/state" })
  deepStrictEqual(path, "/state/ide-adapter/lifecycle-events.log")
})

test("the log is rotated when it has grown past its bound and the archives stay bounded", () => {
  const folder = scratchFolder()
  const logPath = join(folder, "lifecycle-events.log")
  writeFileSync(logPath, "x".repeat(1024 * 1024))

  const tool = createLifecycleEventsTool({ logPath, activityPath: null })
  tool.handle({ kind: "prompt", ide: "opencode", sessionId: "ses_1", prompt: "after the rotation", origin: "user", marks: [], ideDetails: {}, sources: {} })

  const archives = readdirSync(folder).filter((name) => name.startsWith("lifecycle-events-"))
  deepStrictEqual(archives.length, 1)
  ok(readFileSync(logPath, "utf8").includes("after the rotation") === false)
  ok(readFileSync(logPath, "utf8").includes("kind=prompt"))

  // The archives of the rotation are bounded as well.
  for (let index = 0; index < 4; index += 1) {
    writeFileSync(logPath, "x".repeat(1024 * 1024))
    rotateLifecycleEventsLog(logPath, 2)
  }
  const kept = readdirSync(folder).filter((name) => name.startsWith("lifecycle-events-"))
  ok(kept.length <= 2, `the archives are not bounded: ${kept.join(", ")}`)
})

test("a failure of the log is reported and does not stop the session", () => {
  const folder = scratchFolder()
  // A file where the folder of the log should be: the log cannot be written there.
  const blocker = join(folder, "blocker")
  writeFileSync(blocker, "not a folder")

  const failures: string[] = []
  const options: LifecycleEventsOptions = {
    logPath: join(blocker, "lifecycle-events.log"),
    // The heartbeat of taskybara is not part of these tests: a test that wrote it would pause
    // the real taskybara of the machine.
    activityPath: null,
    log: (line) => failures.push(line),
  }
  const tool = createLifecycleEventsTool(options)
  deepStrictEqual(tool.handle({ kind: "prompt", ide: "opencode", sessionId: "ses_1", prompt: "x", origin: "user", marks: [], ideDetails: {}, sources: {} }), [])
  ok(failures.length > 0, "the failure of the log was not reported")
  ok(failures[0].includes("lifecycle-events-logging"))
})

test("the raw events of OpenCode become the events of the interface", () => {
  const translator = createOpenCodeEventTranslator({ cwd: "/work" })

  const created = translator.translate({ type: "session.created", data: { sessionID: "ses_1" } })
  ok(created.ok)
  deepStrictEqual(created.ok && created.event, {
    kind: "session.start",
    ide: "opencode",
    sessionId: "ses_1",
    cwd: "/work",
  })

  const started = translator.translate({
    type: "session.tool.input.started",
    data: { sessionID: "ses_1", id: "call_1", name: "shell", path: "/work", command: "ls" },
  })
  ok(started.ok)
  deepStrictEqual(started.ok && started.event.kind, "tool.before")
  deepStrictEqual(started.ok && started.event.kind === "tool.before" && started.event.tool, "shell")

  const finished = translator.translate({
    type: "session.tool.success",
    data: { sessionID: "ses_1", id: "call_1", output: "the result" },
  })
  ok(finished.ok)
  deepStrictEqual(finished.ok && finished.event.kind === "tool.after" && finished.event.tool, "shell")
  deepStrictEqual(finished.ok && finished.event.kind === "tool.after" && finished.event.result, "the result")

  const deleted = translator.translate({ type: "session.deleted", data: { sessionID: "ses_1" } })
  ok(deleted.ok)
  deepStrictEqual(deleted.ok && deleted.event.kind, "session.end")

  const compacted = translator.translate({
    type: "session.compaction.ended",
    data: { sessionID: "ses_1" },
  })
  ok(compacted.ok)
  deepStrictEqual(compacted.ok && compacted.event.kind, "compaction.after")
})

test("an event the translator does not know is dropped with the reason", () => {
  const translator = createOpenCodeEventTranslator({ cwd: "/work" })

  const unknown = translator.translate({ type: "session.text.ended", data: { sessionID: "ses_1" } })
  deepStrictEqual(unknown.ok ? undefined : { missingField: unknown.missingField, detail: unknown.detail }, {
    missingField: "kind",
    detail: "session.text.ended",
  })

  const withoutSession = translator.translate({ type: "session.created", data: {} })
  deepStrictEqual(withoutSession.ok ? undefined : { missingField: withoutSession.missingField }, {
    missingField: "sessionId",
  })
})

test("the rotation of the log of the server leaves a file it may not touch", () => {
  const folder = scratchFolder()
  const logPath = join(folder, "opencode.log")

  deepStrictEqual(rotateServerLog(logPath, 1024, 2).reason, "missing")

  writeFileSync(logPath, "small")
  deepStrictEqual(rotateServerLog(logPath, 1024, 2).reason, "below-bound")

  writeFileSync(logPath, "x".repeat(2048))
  // No writer of this process holds the file in append mode, so the file is not touched.
  deepStrictEqual(rotateServerLog(logPath, 1024, 2).reason, "not-append-only")
  ok(existsSync(logPath))
})

test("runHook scopes cmon_session per IDE session so repeated hook calls share one session archive", async () => {
  const logDir = scratchFolder()
  const prevLogDir = process.env.CMON_LOG_DIR
  const prevSession = process.env.cmon_session
  const prevArchive = process.env.CLOG_ARCHIVE
  process.env.CMON_LOG_DIR = logDir
  delete process.env.cmon_session
  delete process.env.CLOG_ARCHIVE
  const seenSessions: (string | undefined)[] = []
  try {
    const adapter = createAntigravityAdapter()
    const tool = {
      id: "session-observer",
      handle() {
        seenSessions.push(currentContext().cmon_session)
        return []
      },
    }
    const payload = {
      hookEventName: "PreInvocation",
      conversationId: "conv-shared-1",
      invocationNum: 0,
      lastUserInput: "check logs",
    }
    await runHook({ adapter, tools: [tool], payload })
    await runHook({ adapter, tools: [tool], payload })

    deepStrictEqual(seenSessions, ["antigravity:conv-shared-1", "antigravity:conv-shared-1"])
    const archives = readdirSync(logDir).filter(
      (name) => name.endsWith(".log") && !name.endsWith("_csummary.log") && !name.endsWith("_csummary.1.log"),
    )
    deepStrictEqual(archives, ["session_antigravity__conv-shared-1.log"])
  } finally {
    if (prevLogDir === undefined) delete process.env.CMON_LOG_DIR
    else process.env.CMON_LOG_DIR = prevLogDir
    if (prevSession === undefined) delete process.env.cmon_session
    else process.env.cmon_session = prevSession
    if (prevArchive === undefined) delete process.env.CLOG_ARCHIVE
    else process.env.CLOG_ARCHIVE = prevArchive
  }
})
