import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import type { Adapter } from "../src/adapter.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import type { PromptEvent } from "../src/events.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import { readAntigravityPayload, readClaudeCodePayload, readCodexPayload, readOpenCodePayload } from "./payloads.js"

/**
 * The origin, the fields and the sources of a prompt, for every agentic IDE (SRQ-AIA-016),
 * and the same fields whatever the agentic IDE (SRQ-AIA-001).
 */

/** The archive of a run: cmon-logging writes it into the `_clog` folder it was given. */
function readArchive(dir: string): string {
  const clogDir = join(dir, "_clog")
  return readdirSync(clogDir)
    .filter((file) => file.endsWith(".log"))
    .map((file) => readFileSync(join(clogDir, file), "utf8"))
    .join("\n")
}

/** The prompt event of a payload, and the WARN lines its run wrote. */
async function runPrompt(adapter: Adapter, payload: unknown): Promise<{ event: PromptEvent; warnings: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "prompt-origin-"))
  try {
    const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })
    const result = await runHook({ adapter, tools: [], payload, logger })
    logger.close(0)
    ok(result.event?.kind === "prompt", `the payload gives a prompt event: ${JSON.stringify(result.event)}`)
    // The archive keeps a line in more than one file: a line counts once.
    const warnings = [
      ...new Set(
        readArchive(dir)
          .split("\n")
          .filter((line) => line.includes("the marks of a prompt name no origin")),
      ),
    ]
    return { event: result.event as PromptEvent, warnings }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A transcript of Antigravity whose last entry is the given one. */
function writeTranscript(entries: readonly Record<string, unknown>[]): { path: string; remove: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "ag-transcript-"))
  const path = join(dir, "transcript_full.jsonl")
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n")
  return { path, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/** The OpenCode prompt payload with the given metadata and optional sessionID override. */
function openCodePrompt(metadata?: Record<string, unknown>, sessionID?: string): unknown {
  const recorded = readOpenCodePayload("prompt.json") as { kind: string; payload: Record<string, unknown> }
  return {
    ...recorded,
    payload: {
      ...recorded.payload,
      ...(sessionID ? { sessionID } : {}),
      ...(metadata ? { metadata } : {}),
    },
  }
}

test("a program-marked prompt of OpenCode has the origin program, the sender and no WARN line (SRQ-AIA-016)", async () => {
  const { event, warnings } = await runPrompt(
    createOpenCodeAdapter({}),
    openCodePrompt({ origin: "program", sender: { name: "probe", sessionId: "probe-session", traceId: "probe-trace" } }),
  )
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["metadata.origin:program"])
  deepStrictEqual(event.sender, { name: "probe", sessionId: "probe-session", traceId: "probe-trace" })
  deepStrictEqual(event.sources.sender, { ide: "opencode", field: "metadata.sender" })
  deepStrictEqual(warnings, [])
})

test("a typed prompt of OpenCode has the origin user and every field with its source (SRQ-AIA-016)", async () => {
  const { event, warnings } = await runPrompt(createOpenCodeAdapter({}), openCodePrompt({ origin: "user" }))
  strictEqual(event.origin, "user")
  deepStrictEqual(event.marks, ["metadata.origin:user"])
  strictEqual(event.promptId, "msg_25cca6b3b001QhwgeuxE9yGIsM")
  deepStrictEqual(event.files, [])
  deepStrictEqual(event.ideDetails, { delivery: "steer" })
  deepStrictEqual(event.sources, {
    sessionId: { ide: "opencode", field: "sessionID" },
    prompt: { ide: "opencode", field: "prompt.text" },
    promptId: { ide: "opencode", field: "messageID" },
    files: { ide: "opencode", field: "prompt.files" },
    metadata: { ide: "opencode", field: "metadata" },
    "ideDetails.delivery": { ide: "opencode", field: "delivery" },
  })
  deepStrictEqual(warnings, [])
})

test("a prompt of a harness plugin of OpenCode has the origin program and names the plugin as sender (SRQ-AIA-016)", async () => {
  const { event } = await runPrompt(createOpenCodeAdapter({}), openCodePrompt({ harness: "spec-mirror-freshness" }))
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["metadata.harness"])
  deepStrictEqual(event.sender, { name: "spec-mirror-freshness" })
  deepStrictEqual(event.sources.sender, { ide: "opencode", field: "metadata.harness" })
})

test("a prompt of OpenCode without a mark is unknown and writes one WARN line (SRQ-AIA-016)", async () => {
  const { event, warnings } = await runPrompt(createOpenCodeAdapter({}), openCodePrompt())
  strictEqual(event.origin, "unknown")
  deepStrictEqual(event.marks, [])
  strictEqual(warnings.length, 1, `one WARN line: ${warnings.join("\n")}`)
  ok(warnings[0]!.includes("ide=opencode"), warnings[0])
  ok(warnings[0]!.includes("session_id=ses_da33594cfffed8Y0j5FQ0s70mV"), warnings[0])
  ok(warnings[0]!.includes("marks="), warnings[0])
})

test("a prompt of OpenCode with both marks is unknown and writes one WARN line naming both (SRQ-AIA-016)", async () => {
  const { event, warnings } = await runPrompt(
    createOpenCodeAdapter({}),
    openCodePrompt({ origin: "user", harness: "spec-mirror-freshness" }),
  )
  strictEqual(event.origin, "unknown")
  strictEqual(warnings.length, 1)
  ok(warnings[0]!.includes("metadata.origin:user") && warnings[0]!.includes("metadata.harness"), warnings[0])
})

test("a headless taskybara session prompt of OpenCode has origin program, sender taskybara and no WARN line (SRQ-AIA-016)", async () => {
  const sid = "ses_taskybara-t-966553-1797886187035"
  const { event, warnings } = await runPrompt(createOpenCodeAdapter({}), openCodePrompt(undefined, sid))
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["session:taskybara"])
  deepStrictEqual(event.sender, { name: "taskybara", sessionId: sid })
  deepStrictEqual(event.sources.sender, { ide: "opencode", field: "sessionID" })
  deepStrictEqual(warnings, [])
})

test("a taskybara OpenCode prompt also carrying a TUI user mark resolves to unknown with one WARN line (SRQ-AIA-016)", async () => {
  const sid = "ses_taskybara-t-966553-1797886187035"
  const { event, warnings } = await runPrompt(createOpenCodeAdapter({}), openCodePrompt({ origin: "user" }, sid))
  strictEqual(event.origin, "unknown")
  strictEqual(warnings.length, 1)
  ok(warnings[0]!.includes("metadata.origin:user") && warnings[0]!.includes("session:taskybara"), warnings[0])
})

test("a prompt of Claude Code has the origin user, every field with its source and no WARN line (SRQ-AIA-016)", async () => {
  const payload = readClaudeCodePayload("prompt.json")
  const { event, warnings } = await runPrompt(createClaudeCodeAdapter(), payload)
  strictEqual(event.origin, "user")
  deepStrictEqual(event.marks, ["hook:UserPromptSubmit"])
  strictEqual(event.promptId, payload.prompt_id)
  strictEqual(event.cwd, payload.cwd)
  strictEqual(event.permissionMode, payload.permission_mode)
  strictEqual(event.transcriptPath, payload.transcript_path)
  deepStrictEqual(event.ideDetails, { scratchpad_dir: payload.scratchpad_dir, hook_event_name: "UserPromptSubmit" })
  deepStrictEqual(event.sources.permissionMode, { ide: "claude-code", field: "permission_mode" })
  deepStrictEqual(event.sources["ideDetails.scratchpad_dir"], { ide: "claude-code", field: "scratchpad_dir" })
  deepStrictEqual(warnings, [])
})

test("a Claude Code <task-notification> prompt has origin program and no WARN line (SRQ-AIA-016)", async () => {
  const payload = {
    ...readClaudeCodePayload("prompt.json"),
    prompt:
      '<task-notification>\n<task-id>bm6dj76cb</task-id>\n<summary>Monitor event: "t-dbf468 run"</summary>\n</task-notification>',
  }
  const { event, warnings } = await runPrompt(createClaudeCodeAdapter(), payload)
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["prompt:task-notification"])
  deepStrictEqual(warnings, [])
})

test("a human Claude Code prompt mentioning <task-notification> stays origin user (SRQ-AIA-016)", async () => {
  const payload = {
    ...readClaudeCodePayload("prompt.json"),
    prompt: "<task-notification> parsing seems broken — please inspect it",
  }
  const { event, warnings } = await runPrompt(createClaudeCodeAdapter(), payload)
  strictEqual(event.origin, "user")
  deepStrictEqual(event.marks, ["hook:UserPromptSubmit"])
  deepStrictEqual(warnings, [])
})

test("Claude Code cross-session envelopes and idle notices have origin program while human mentions and pasted content stay user (SRQ-AIA-016)", async () => {
  const peerMsg = {
    ...readClaudeCodePayload("prompt.json"),
    prompt:
      '<cross-session-message from="uds:/run/user/1000/cc-socks/2865682.sock" from-name="review" from-mode="prompting">\nHandover from peer session.\n</cross-session-message>',
  }
  const peerRes = await runPrompt(createClaudeCodeAdapter(), peerMsg)
  strictEqual(peerRes.event.origin, "program")
  deepStrictEqual(peerRes.event.marks, ["prompt:cross-session-message"])
  deepStrictEqual(peerRes.warnings, [])

  const idleNotice = {
    ...readClaudeCodePayload("prompt.json"),
    prompt:
      '[Cross-session idle notice] "Best task for Claude Fable", which you asked to be notified about, is idle now — it finished a turn at 12:41.',
  }
  const idleRes = await runPrompt(createClaudeCodeAdapter(), idleNotice)
  strictEqual(idleRes.event.origin, "program")
  deepStrictEqual(idleRes.event.marks, ["prompt:cross-session-idle-notice"])
  deepStrictEqual(idleRes.warnings, [])

  for (const humanPrompt of [
    "<cross-session-message> should be classified as program — please fix it",
    "[Cross-session idle notice] formatting looks noisy",
    '<pasted_content id="4bac">idea: start the workflow animation cleanly</pasted_content>',
  ]) {
    const res = await runPrompt(createClaudeCodeAdapter(), {
      ...readClaudeCodePayload("prompt.json"),
      prompt: humanPrompt,
    })
    strictEqual(res.event.origin, "user", `human prompt stays user: ${humanPrompt}`)
    deepStrictEqual(res.event.marks, ["hook:UserPromptSubmit"])
    deepStrictEqual(res.warnings, [])
  }
})

test("a prompt of Codex has the origin user, the model and no WARN line (SRQ-AIA-016)", async () => {
  const payload = readCodexPayload("0.178.0-alpha.5", "prompt.json")
  const { event, warnings } = await runPrompt(createCodexAdapter({}), payload)
  strictEqual(event.origin, "user")
  deepStrictEqual(event.marks, ["hook:UserPromptSubmit"])
  strictEqual(event.promptId, payload.turn_id)
  strictEqual(event.model, payload.model)
  deepStrictEqual(event.sources.promptId, { ide: "codex", field: "turn_id" })
  deepStrictEqual(event.sources.model, { ide: "codex", field: "model" })
  deepStrictEqual(warnings, [])
})

test("an app-generated suggestion prompt of Codex desktop has the origin program and no WARN line (SRQ-AIA-016)", async () => {
  const payload = {
    ...readCodexPayload("0.178.0-alpha.5", "prompt.json"),
    prompt:
      "This is an app-generated request for a suggested next user message. The user did not write this message. Suggest one concise follow-up.",
  }
  const { event, warnings } = await runPrompt(createCodexAdapter({}), payload)
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["prompt:app-generated-suggestion"])
  deepStrictEqual(warnings, [])
})

test("a typed prompt of Antigravity has the origin user and no WARN line (SRQ-AIA-016)", async (t) => {
  const transcript = writeTranscript([{ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "hi" }])
  t.after(transcript.remove)
  const payload: Record<string, unknown> = { ...readAntigravityPayload("prompt.json"), transcriptPath: transcript.path }
  const { event, warnings } = await runPrompt(createAntigravityAdapter(), payload)
  strictEqual(event.origin, "user")
  deepStrictEqual(event.marks, ["transcript:USER_INPUT"])
  strictEqual(event.prompt, payload.lastUserInput)
  strictEqual(event.model, payload.modelName)
  deepStrictEqual(event.sources.prompt, { ide: "antigravity", field: "lastUserInput" })
  deepStrictEqual(event.sources.model, { ide: "antigravity", field: "modelName" })
  deepStrictEqual(event.ideDetails.workspacePaths, payload.workspacePaths)
  deepStrictEqual(warnings, [])
})

test("a wakeup of Antigravity after the flush is a program prompt with the text of the system message (SRQ-AIA-016)", async (t) => {
  const transcript = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "do 2 now!" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Waiting..." },
    { step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] task finished" },
  ])
  t.after(transcript.remove)
  const payload: Record<string, unknown> = {
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 3,
    transcriptPath: transcript.path,
  }
  const { event, warnings } = await runPrompt(createAntigravityAdapter(), payload)
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["transcript:SYSTEM_MESSAGE"])
  strictEqual(event.prompt, "[Message] task finished")
  deepStrictEqual(event.sources.prompt, { ide: "antigravity", field: "transcript.content" })
  strictEqual(event.ideDetails.lastUserInput, payload.lastUserInput, "the repeated input of the developer stays a detail")
  deepStrictEqual(warnings, [])
})

test("a wakeup of Antigravity before the flush is a program prompt that names the wakeup (SRQ-AIA-016)", async (t) => {
  const transcript = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "do 2 now!" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Waiting..." },
  ])
  t.after(transcript.remove)
  const payload: Record<string, unknown> = {
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 3,
    transcriptPath: transcript.path,
  }
  const { event } = await runPrompt(createAntigravityAdapter(), payload)
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["transcript:PLANNER_RESPONSE"])
  ok(event.prompt.includes("wakeup"), event.prompt)
  deepStrictEqual(event.sources.prompt, { ide: "antigravity", field: "transcript.type" })
})

test("a prompt of Antigravity without a readable transcript is unknown and writes one WARN line (SRQ-AIA-016)", async () => {
  const payload = { ...readAntigravityPayload("prompt.json"), transcriptPath: join(tmpdir(), "no-such-transcript.jsonl") }
  const { event, warnings } = await runPrompt(createAntigravityAdapter(), payload)
  strictEqual(event.origin, "unknown")
  strictEqual(warnings.length, 1)
  ok(warnings[0]!.includes("ide=antigravity"), warnings[0])
})

test("Antigravity skips hook-injected SYSTEM_SDK steps and handles wakeup SYSTEM_MESSAGE flushes at initialNumSteps without falling back to unknown (SRQ-AIA-016)", async (t) => {
  // Turn 1 where SessionStart already flushed a SYSTEM_SDK message at step_index === initialNumSteps (1).
  const turn1 = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "hi" },
    { step_index: 1, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", content: "injected by a SessionStart hook" },
  ])
  t.after(turn1.remove)
  const turn1Res = await runPrompt(createAntigravityAdapter(), {
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 1,
    transcriptPath: turn1.path,
  })
  strictEqual(turn1Res.event.origin, "user")
  deepStrictEqual(turn1Res.event.marks, ["transcript:USER_INPUT"])
  deepStrictEqual(turn1Res.warnings, [])

  // Live wakeup race where Antigravity flushed SYSTEM_MESSAGE at step_index === initialNumSteps (2) before PreInvocation read it.
  const race = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "1A, 2B" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Running..." },
    { step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] background task finished" },
  ])
  t.after(race.remove)
  const raceRes = await runPrompt(createAntigravityAdapter(), {
    ...readAntigravityPayload("prompt.json"),
    lastUserInput: "1A, 2B",
    initialNumSteps: 2,
    transcriptPath: race.path,
  })
  strictEqual(raceRes.event.origin, "program")
  deepStrictEqual(raceRes.event.marks, ["transcript:SYSTEM_MESSAGE"])
  strictEqual(raceRes.event.prompt, "[Message] background task finished")
  deepStrictEqual(raceRes.warnings, [])

  // Dual simultaneous wakeup flush followed by a hook-injected SYSTEM_SDK step still classifies as program.
  const dualRace = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "A" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Waiting..." },
    { step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] task 1 finished" },
    { step_index: 3, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] task 2 finished" },
    { step_index: 4, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", content: "injected by a PreInvocation hook" },
  ])
  t.after(dualRace.remove)
  const dualRes = await runPrompt(createAntigravityAdapter(), {
    ...readAntigravityPayload("prompt.json"),
    lastUserInput: "A",
    initialNumSteps: 2,
    transcriptPath: dualRace.path,
  })
  strictEqual(dualRes.event.origin, "program")
  deepStrictEqual(dualRes.event.marks, ["transcript:SYSTEM_MESSAGE"])
  strictEqual(dualRes.event.prompt, "[Message] task 2 finished")
  deepStrictEqual(dualRes.warnings, [])

  // Replay against a later transcript ending in SYSTEM_MESSAGE whose predecessor is already >= initialNumSteps stays unknown.
  const stale = writeTranscript([
    { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "hi" },
    { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", content: "Done." },
    { step_index: 2, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "[Message] much later wakeup" },
  ])
  t.after(stale.remove)
  const staleRes = await runPrompt(createAntigravityAdapter(), {
    ...readAntigravityPayload("prompt.json"),
    initialNumSteps: 1,
    transcriptPath: stale.path,
  })
  strictEqual(staleRes.event.origin, "unknown")
  strictEqual(staleRes.warnings.length, 1)
})

test("an Antigravity subagent prompt with distinct rootConversationId has origin program, ide:subagent mark, parentSessionId, and zero WARN lines (SRQ-AIA-016)", async (t) => {
  const transcript = writeTranscript([{ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "audit docs" }])
  t.after(transcript.remove)
  const parentId = "5ac4869a-9860-4f49-9fbd-5a1dddfe74ee"
  const childId = "ac229b04-922a-48de-a521-f9ed55b51761"
  const { event, warnings } = await runPrompt(createAntigravityAdapter(), {
    ...readAntigravityPayload("prompt.json"),
    conversationId: childId,
    rootConversationId: parentId,
    lastUserInput: "audit docs",
    transcriptPath: transcript.path,
  })
  strictEqual(event.origin, "program")
  deepStrictEqual(event.marks, ["ide:subagent"])
  strictEqual(event.parentSessionId, parentId)
  deepStrictEqual(event.sender, { name: "antigravity-subagent", sessionId: parentId })
  deepStrictEqual(warnings, [])
})

test("the prompt event has the same fields for every agentic IDE (SRQ-AIA-001)", async (t) => {
  const transcript = writeTranscript([{ step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "hi" }])
  t.after(transcript.remove)
  const events = [
    (await runPrompt(createClaudeCodeAdapter(), readClaudeCodePayload("prompt.json"))).event,
    (await runPrompt(createCodexAdapter({}), readCodexPayload("0.178.0-alpha.5", "prompt.json"))).event,
    (await runPrompt(createOpenCodeAdapter({}), openCodePrompt({ origin: "user" }))).event,
    (
      await runPrompt(createAntigravityAdapter(), {
        ...readAntigravityPayload("prompt.json"),
        transcriptPath: transcript.path,
      })
    ).event,
  ]
  for (const event of events) {
    for (const field of ["kind", "ide", "sessionId", "prompt", "origin", "marks", "ideDetails", "sources"]) {
      ok(field in event, `${event.ide} carries ${field}`)
    }
    for (const field of Object.keys(event.sources)) {
      if (field.startsWith("ideDetails.")) ok(field.slice("ideDetails.".length) in event.ideDetails, `${event.ide}: ${field}`)
      else ok(field in event, `${event.ide}: the source of ${field} names a field the event carries`)
    }
  }
})
