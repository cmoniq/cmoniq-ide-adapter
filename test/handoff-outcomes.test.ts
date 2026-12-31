import { deepStrictEqual, ok, rejects, strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Action } from "../src/actions.js"
import type { Adapter } from "../src/adapter.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { dispatchEvent } from "../src/dispatcher.js"
import type { Event } from "../src/events.js"
import type { ToolHandoffOutcome } from "../src/handoff.js"
import { createInterfaceLogger } from "../src/logging.js"
import { createOpenCodeProgram, type OpenCodeProgramContext } from "../src/programs/opencode.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import {
  readAntigravityPayload,
  readClaudeCodePayload,
  readCodexPayload,
  readOpenCodePayload,
} from "./payloads.js"

const silentLogger = () => createInterfaceLogger({ console: false })

function readAllFilesInDir(dir: string): string {
  if (!existsSync(dir)) return ""
  const chunks: string[] = []
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      if (entry.isDirectory()) walk(full)
      else chunks.push(readFileSync(full, "utf8"))
    }
  }
  walk(dir)
  return chunks.join("\n")
}

test("Check 1 (Codex, Claude Code, Antigravity): per-tool outcomes match independently captured hook answers including report() replacements", async () => {
  // 1. Codex: prompt say + replaced withdraw, tool-before refuse+say, compaction-before uncarried.
  const codexOutcomes: ToolHandoffOutcome[] = []
  let codexCapturedStdout = ""
  const codexTool: Tool = {
    id: "codex-guidance",
    handle: (event) => {
      if (event.kind === "prompt") {
        return [
          { kind: "say", text: "codex prompt guidance" },
          { kind: "withdraw", id: "old-rule", text: "stop old-rule" },
        ]
      }
      if (event.kind === "compaction.before") {
        return [{ kind: "inform-compaction", text: "preserve summary note" }]
      }
      return []
    },
    report: (report) =>
      report.action.kind === "withdraw" ? [{ kind: "say", text: report.action.text }] : [],
    onHandoff: (outcome) => {
      codexOutcomes.push(outcome)
    },
  }
  const codexPrompt = await runHook({
    adapter: createCodexAdapter({}),
    tools: [codexTool],
    payload: readCodexPayload("0.177.4", "prompt.json"),
    logger: silentLogger(),
    commitAnswer: ({ stdout }) => {
      codexCapturedStdout = stdout
      return "stdout-write"
    },
  })
  deepStrictEqual(JSON.parse(codexCapturedStdout), {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: "codex prompt guidance\n\nstop old-rule",
    },
  })
  strictEqual(codexOutcomes.length, 1)
  deepStrictEqual(codexPrompt.outcomes, codexOutcomes)
  strictEqual(codexOutcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(codexOutcomes[0]!.actions[0]!.boundary, "stdout-write")
  strictEqual(codexOutcomes[0]!.actions[1]!.status, "replaced")
  strictEqual(codexOutcomes[0]!.actions[1]!.boundary, "stdout-write")
  strictEqual(codexOutcomes[0]!.actions[1]!.replacements?.[0]?.status, "emitted")
  strictEqual(codexOutcomes[0]!.actions[1]!.replacements?.[0]?.boundary, "stdout-write")

  const codexCompact = await runHook({
    adapter: createCodexAdapter({}),
    tools: [codexTool],
    payload: readCodexPayload("0.177.4", "compaction-before.json"),
    logger: silentLogger(),
  })
  strictEqual(codexCompact.stdout, "")
  strictEqual(codexCompact.outcomes[0]!.actions[0]!.status, "uncarried")
  strictEqual(codexCompact.outcomes[0]!.actions[0]!.boundary, "none")

  // 2. Claude Code: prompt say + replaced withdraw, plus PreCompact truncation boundary.
  const claudeOutcomes: ToolHandoffOutcome[] = []
  const claudeTool: Tool = {
    id: "claude-guidance",
    handle: (event) => {
      if (event.kind === "prompt") {
        return [
          { kind: "say", text: "claude prompt note" },
          { kind: "withdraw", id: "obsolete", text: "drop obsolete" },
        ]
      }
      if (event.kind === "compaction.before") {
        return [
          { kind: "inform-compaction", text: "A".repeat(6000) },
          { kind: "inform-compaction", text: "B".repeat(5000) },
          { kind: "inform-compaction", text: "C".repeat(200) },
        ]
      }
      return []
    },
    report: (report) =>
      report.action.kind === "withdraw" ? [{ kind: "say", text: report.action.text }] : [],
    onHandoff: (outcome) => {
      claudeOutcomes.push(outcome)
    },
  }
  const claudePrompt = await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [claudeTool],
    payload: readClaudeCodePayload("prompt.json"),
    logger: silentLogger(),
  })
  deepStrictEqual(JSON.parse(claudePrompt.stdout), {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: "claude prompt note\n\ndrop obsolete",
    },
  })
  strictEqual(claudeOutcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(claudeOutcomes[0]!.actions[0]!.boundary, "hook-answer")
  strictEqual(claudeOutcomes[0]!.actions[1]!.status, "replaced")
  strictEqual(claudeOutcomes[0]!.actions[1]!.boundary, "hook-answer")

  const claudeCompact = await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [claudeTool],
    payload: readClaudeCodePayload("compaction-before.json"),
    logger: silentLogger(),
  })
  strictEqual(claudeCompact.stdout.length, 9999)
  strictEqual(claudeCompact.outcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(claudeCompact.outcomes[0]!.actions[0]!.truncated, undefined)
  strictEqual(claudeCompact.outcomes[0]!.actions[1]!.status, "emitted")
  strictEqual(claudeCompact.outcomes[0]!.actions[1]!.truncated, true)
  strictEqual(claudeCompact.outcomes[0]!.actions[2]!.status, "unconfirmed")
  strictEqual(claudeCompact.outcomes[0]!.actions[2]!.boundary, "none")
  strictEqual(claudeCompact.outcomes[0]!.actions[2]!.truncated, true)

  // 3. Antigravity: prompt say + replaced withdraw into injectSteps; tool.after attach uncarried.
  const agyOutcomes: ToolHandoffOutcome[] = []
  const agyTool: Tool = {
    id: "agy-guidance",
    handle: (event) => {
      if (event.kind === "prompt") {
        return [
          { kind: "say", text: "agy prompt note" },
          { kind: "withdraw", id: "old", text: "drop old" },
        ]
      }
      if (event.kind === "tool.after") {
        return [{ kind: "attach", text: "note on the result" }]
      }
      return []
    },
    report: (report) =>
      report.action.kind === "withdraw" ? [{ kind: "say", text: report.action.text }] : [],
    onHandoff: (outcome) => {
      agyOutcomes.push(outcome)
    },
  }
  const agyPrompt = await runHook({
    adapter: createAntigravityAdapter(),
    tools: [agyTool],
    payload: readAntigravityPayload("prompt.json"),
    logger: silentLogger(),
  })
  deepStrictEqual(JSON.parse(agyPrompt.stdout), {
    injectSteps: [
      { systemMessage: { systemMessage: "agy prompt note" } },
      { systemMessage: { systemMessage: "drop old" } },
    ],
  })
  strictEqual(agyOutcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(agyOutcomes[0]!.actions[0]!.boundary, "hook-answer")
  strictEqual(agyOutcomes[0]!.actions[1]!.status, "replaced")
  strictEqual(agyOutcomes[0]!.actions[1]!.replacements?.[0]?.status, "emitted")

  const agyAfter = await runHook({
    adapter: createAntigravityAdapter(),
    tools: [agyTool],
    payload: readAntigravityPayload("tool-after.json"),
    logger: silentLogger(),
  })
  strictEqual(agyAfter.stdout, "")
  strictEqual(agyAfter.outcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(agyAfter.outcomes[0]!.actions[0]!.boundary, "next-model-call")
})

test("Check 1 (OpenCode): per-tool outcomes match synthetic writes, layered result mutations, compaction system prompts, and report() replacements", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const syntheticWrites: { sessionID: string; text: string }[] = []
  const compactCalls: { sessionID: string }[] = []
  const toolAOutcomes: ToolHandoffOutcome[] = []
  const toolBOutcomes: ToolHandoffOutcome[] = []

  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`session:${name}`, handler as (input: unknown) => Promise<void>)
      },
      synthetic: async (input: { sessionID: string; text: string }) => {
        syntheticWrites.push(input)
      },
      compact: async (input: { sessionID: string }) => {
        compactCalls.push(input)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`tool:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
  } as unknown as OpenCodeProgramContext

  const toolA: Tool = {
    id: "tool-a",
    handle: (event) => {
      if (event.kind === "prompt") {
        return [
          { kind: "say", text: "alpha note" },
          { kind: "withdraw", id: "x", text: "remove x" },
        ]
      }
      if (event.kind === "tool.after") return [{ kind: "attach", text: "attach A" }]
      if (event.kind === "compaction.before") return [{ kind: "inform-compaction", text: "keep A" }]
      return []
    },
    report: (report) =>
      report.action.kind === "withdraw" ? [{ kind: "say", text: report.action.text }] : [],
    onHandoff: (outcome) => {
      toolAOutcomes.push(outcome)
    },
  }
  const toolB: Tool = {
    id: "tool-b",
    handle: (event) => {
      if (event.kind === "prompt") return [{ kind: "trigger-compaction", reason: "above ceiling" }]
      if (event.kind === "tool.after") return [{ kind: "attach", text: "attach B" }]
      if (event.kind === "compaction.before") return [{ kind: "inform-compaction", text: "keep B" }]
      return []
    },
    onHandoff: (outcome) => {
      toolBOutcomes.push(outcome)
    },
  }

  const teardown = await createOpenCodeProgram(ctx, { tools: [toolA, toolB], logger: silentLogger() })
  try {
    // 1. Prompt: synthetic write + replaced withdraw + compact call.
    const promptBody = readOpenCodePayload("prompt.json").payload as Record<string, unknown>
    await hooks.get("session:prompt")!(promptBody)
    deepStrictEqual(
      syntheticWrites.map((w) => w.text),
      ["alpha note", "remove x"],
    )
    deepStrictEqual(compactCalls, [{ sessionID: promptBody.sessionID }])
    strictEqual(toolAOutcomes[0]!.actions[0]!.status, "emitted")
    strictEqual(toolAOutcomes[0]!.actions[0]!.boundary, "synthetic-write")
    strictEqual(toolAOutcomes[0]!.actions[1]!.status, "replaced")
    strictEqual(toolAOutcomes[0]!.actions[1]!.boundary, "synthetic-write")
    strictEqual(toolBOutcomes[0]!.actions[0]!.status, "emitted")
    strictEqual(toolBOutcomes[0]!.actions[0]!.boundary, "compact-call")

    // 2. tool.after: BOTH tools attach onto input.result and observe result-mutation AFTER write.
    const call = {
      sessionID: "ses_oc",
      tool: "read",
      input: { path: "a.ts" },
      result: { content: [{ type: "text", text: "original" }] },
    }
    let resultSeenInCallback: unknown
    toolA.onHandoff = (outcome) => {
      resultSeenInCallback = call.result
      toolAOutcomes.push(outcome)
    }
    await hooks.get("tool:execute.after")!(call)
    deepStrictEqual(call.result.content, [
      { type: "text", text: "original" },
      { type: "text", text: "attach A" },
      { type: "text", text: "attach B" },
    ])
    strictEqual(resultSeenInCallback, call.result, "onHandoff runs after input.result mutation completes")
    strictEqual(toolAOutcomes[1]!.actions[0]!.status, "emitted")
    strictEqual(toolAOutcomes[1]!.actions[0]!.boundary, "result-mutation")
    strictEqual(toolBOutcomes[1]!.actions[0]!.status, "emitted")
    strictEqual(toolBOutcomes[1]!.actions[0]!.boundary, "result-mutation")

    // 3. compaction.before: BOTH tools push onto compaction.system and observe compaction-system.
    const compaction = { sessionID: "ses_oc", system: [] as { type: string; text: string }[] }
    await hooks.get("session:compaction")!(compaction)
    deepStrictEqual(compaction.system, [
      { type: "text", text: "keep A" },
      { type: "text", text: "keep B" },
    ])
    strictEqual(toolAOutcomes[2]!.actions[0]!.status, "emitted")
    strictEqual(toolAOutcomes[2]!.actions[0]!.boundary, "compaction-system")
    strictEqual(toolBOutcomes[2]!.actions[0]!.status, "emitted")
    strictEqual(toolBOutcomes[2]!.actions[0]!.boundary, "compaction-system")
  } finally {
    teardown()
  }
})

test("Check 2: missing synthetic/compact/permission writers and unattachable tool results report unconfirmed (distinguishable from success)", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const observed: ToolHandoffOutcome[] = []
  const ctxWithoutWriters = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`session:${name}`, handler as (input: unknown) => Promise<void>)
      },
      // Intentionally omit `synthetic` and `compact`.
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`tool:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
    // Intentionally omit `permission`.
  } as unknown as OpenCodeProgramContext

  const probeTool: Tool = {
    id: "probe",
    handle: (event) => {
      if (event.kind === "prompt") {
        return [
          { kind: "say", text: "unsent guidance" },
          { kind: "withdraw", id: "w", text: "unsent withdrawal" },
          { kind: "trigger-compaction", reason: "unsent compact" },
        ]
      }
      if (event.kind === "tool.before") return [{ kind: "ask", reason: "unsent ask" }]
      if (event.kind === "tool.after") return [{ kind: "attach", text: "no result field" }]
      return []
    },
    report: (report) =>
      report.action.kind === "withdraw" ? [{ kind: "say", text: report.action.text }] : [],
    onHandoff: (outcome) => {
      observed.push(outcome)
    },
  }

  const teardown = await createOpenCodeProgram(ctxWithoutWriters, {
    tools: [probeTool],
    logger: silentLogger(),
  })
  try {
    await hooks.get("session:prompt")!({ sessionID: "ses_missing", prompt: { text: "hi" } })
    await hooks.get("tool:execute.before")!({ sessionID: "ses_missing", tool: "bash", input: {} })
    await hooks.get("tool:execute.after")!({ sessionID: "ses_missing", tool: "bash", input: {}, result: {} })

    // Prompt: say unconfirmed, withdraw stays uncarried (its say replacement was unconfirmed!), compact unconfirmed.
    strictEqual(observed[0]!.actions[0]!.status, "unconfirmed")
    strictEqual(observed[0]!.actions[0]!.boundary, "none")
    strictEqual(observed[0]!.actions[1]!.status, "uncarried")
    strictEqual(observed[0]!.actions[1]!.boundary, "none")
    strictEqual(observed[0]!.actions[1]!.replacements?.[0]?.status, "unconfirmed")
    strictEqual(observed[0]!.actions[2]!.status, "unconfirmed")
    strictEqual(observed[0]!.actions[2]!.boundary, "none")

    // tool.before ask: missing permission.assert -> unconfirmed.
    strictEqual(observed[1]!.actions[0]!.status, "unconfirmed")
    strictEqual(observed[1]!.actions[0]!.boundary, "none")

    // tool.after attach with non-attachable result `{}` -> unconfirmed.
    strictEqual(observed[2]!.actions[0]!.status, "unconfirmed")
    strictEqual(observed[2]!.actions[0]!.boundary, "none")
  } finally {
    teardown()
  }

  // Direct createOpenCodeAdapter({}) also distinguishes unconfirmed say and leaves answer.say empty.
  const direct = await runHook({
    adapter: createOpenCodeAdapter({}),
    tools: [{ id: "t", handle: () => [{ kind: "say", text: "nowhere" }] }],
    payload: readOpenCodePayload("prompt.json"),
    logger: silentLogger(),
  })
  deepStrictEqual((direct.answer as { say: string[] }).say, [])
  strictEqual(direct.outcomes[0]!.actions[0]!.status, "unconfirmed")
  strictEqual(direct.outcomes[0]!.actions[0]!.boundary, "none")
})

test("Check 2: thrown carry, throwing commitAnswer, mixed multi-tool actions, and partial success before OpenCode refusal", async () => {
  // 1. Partial success before refusal in OpenCode: Tool A synthetic succeeds, Tool B refuses, Tool C skipped.
  const written: string[] = []
  const byTool = new Map<string, ToolHandoffOutcome>()
  const ocAdapter = createOpenCodeAdapter({
    session: {
      synthetic: async ({ text }) => {
        written.push(text)
      },
    },
  })
  const toolA: Tool = {
    id: "tool-a",
    order: 0,
    handle: () => [{ kind: "say", text: "context before refusal" }],
    onHandoff: (o) => {
      byTool.set(o.tool, o)
    },
  }
  const toolB: Tool = {
    id: "tool-b",
    order: 5,
    handle: () => [{ kind: "refuse", reason: "blocked by policy" }],
    onHandoff: (o) => {
      byTool.set(o.tool, o)
    },
  }
  const toolC: Tool = {
    id: "tool-c",
    order: 10,
    handle: () => [{ kind: "say", text: "never written after refusal" }],
    onHandoff: (o) => {
      byTool.set(o.tool, o)
    },
  }
  const idleTool: Tool = {
    id: "idle-tool",
    order: 15,
    handle: () => [],
    onHandoff: (o) => {
      byTool.set(o.tool, o)
    },
  }

  await rejects(
    () =>
      runHook({
        adapter: ocAdapter,
        tools: [toolA, toolB, toolC, idleTool],
        payload: readOpenCodePayload("request.json"),
        logger: silentLogger(),
      }),
    /blocked by policy/,
  )
  deepStrictEqual(written, ["context before refusal"])
  strictEqual(byTool.get("tool-a")?.actions[0]?.status, "emitted")
  strictEqual(byTool.get("tool-a")?.actions[0]?.boundary, "synthetic-write")
  strictEqual(byTool.get("tool-b")?.actions[0]?.status, "emitted")
  strictEqual(byTool.get("tool-b")?.actions[0]?.boundary, "refusal-throw")
  strictEqual(byTool.get("tool-c")?.actions[0]?.status, "unconfirmed")
  strictEqual(byTool.get("tool-c")?.actions[0]?.boundary, "none")
  strictEqual(byTool.has("idle-tool"), false, "idle tools requesting zero actions are not notified")

  // 2. Throwing synthetic writer in OpenCode still runs subsequent guard refusal and reports failure accurately.
  const synthFailOutcomes = new Map<string, ToolHandoffOutcome>()
  const failingSynthAdapter = createOpenCodeAdapter({
    session: {
      synthetic: async ({ text }) => {
        if (text === "fail-me") throw new Error("synthetic transport closed")
      },
    },
  })
  await rejects(
    () =>
      runHook({
        adapter: failingSynthAdapter,
        tools: [
          {
            id: "ok-say",
            order: 0,
            handle: () => [{ kind: "say", text: "succeeds" }],
            onHandoff: (o) => {
              synthFailOutcomes.set(o.tool, o)
            },
          },
          {
            id: "bad-say",
            order: 1,
            handle: () => [{ kind: "say", text: "fail-me" }],
            onHandoff: (o) => {
              synthFailOutcomes.set(o.tool, o)
            },
          },
          {
            id: "guard",
            order: 2,
            handle: () => [{ kind: "refuse", reason: "guard still enforces" }],
            onHandoff: (o) => {
              synthFailOutcomes.set(o.tool, o)
            },
          },
        ],
        payload: readOpenCodePayload("request.json"),
        logger: silentLogger(),
      }),
    /guard still enforces/,
  )
  strictEqual(synthFailOutcomes.get("ok-say")?.actions[0]?.status, "emitted")
  strictEqual(synthFailOutcomes.get("bad-say")?.actions[0]?.status, "failed")
  strictEqual(synthFailOutcomes.get("bad-say")?.actions[0]?.boundary, "none")
  strictEqual(synthFailOutcomes.get("guard")?.actions[0]?.status, "emitted")
  strictEqual(synthFailOutcomes.get("guard")?.actions[0]?.boundary, "refusal-throw")

  // 3. Thrown custom Adapter.carry() notifies tool.onHandoff with status "failed" before re-throwing.
  const thrownCarryOutcomes: ToolHandoffOutcome[] = []
  const throwingAdapter: Adapter = {
    ...createClaudeCodeAdapter(),
    carryWithOutcomes: undefined,
    carry: () => {
      throw Object.assign(new Error("adapter carry exploded"), { code: "E_CARRY" })
    },
  }
  await rejects(
    () =>
      runHook({
        adapter: throwingAdapter,
        tools: [
          {
            id: "victim",
            handle: () => [{ kind: "say", text: "never emitted" }],
            onHandoff: (o) => {
              thrownCarryOutcomes.push(o)
            },
          },
        ],
        payload: readClaudeCodePayload("prompt.json"),
        logger: silentLogger(),
      }),
    /adapter carry exploded/,
  )
  strictEqual(thrownCarryOutcomes.length, 1)
  strictEqual(thrownCarryOutcomes[0]!.actions[0]!.status, "failed")
  strictEqual(thrownCarryOutcomes[0]!.actions[0]!.boundary, "none")

  // 4. Throwing commitAnswer (stdout EPIPE) marks hook-answer actions "failed" before onHandoff.
  const commitFailOutcomes: ToolHandoffOutcome[] = []
  await rejects(
    () =>
      runHook({
        adapter: createClaudeCodeAdapter(),
        tools: [
          {
            id: "writer",
            handle: () => [{ kind: "say", text: "lost to EPIPE" }],
            onHandoff: (o) => {
              commitFailOutcomes.push(o)
            },
          },
        ],
        payload: readClaudeCodePayload("prompt.json"),
        logger: silentLogger(),
        commitAnswer: () => {
          throw Object.assign(new Error("broken pipe"), { code: "EPIPE" })
        },
      }),
    /broken pipe/,
  )
  strictEqual(commitFailOutcomes[0]!.actions[0]!.status, "failed")
  strictEqual(commitFailOutcomes[0]!.actions[0]!.boundary, "none")
  ok(commitFailOutcomes[0]!.actions[0]!.reason?.includes("EPIPE"))
})

test("Check 2: reporting failures (report() and onHandoff()) preserve guard decisions and never leak prompt text into logs", async (t) => {
  const logDir = mkdtempSync(join(tmpdir(), "ide-adapter-handoff-logs-"))
  t.after(() => rmSync(logDir, { recursive: true, force: true }))

  const SECRET_PROMPT = "TOP_SECRET_PROMPT_SENTINEL_98412"
  const SECRET_ACTION = "TOP_SECRET_ACTION_SENTINEL_77391"
  const logger = createInterfaceLogger({ dir: logDir, console: false })

  const leakyTool: Tool = {
    id: "leaky-tool",
    order: 0,
    handle: () => [
      { kind: "withdraw", id: "sec", text: SECRET_ACTION },
      { kind: "ask", reason: "lower-priority ask" },
    ],
    report: () => {
      throw new Error(`report failed while handling ${SECRET_PROMPT} and ${SECRET_ACTION}`)
    },
    onHandoff: () => {
      throw new Error(`onHandoff failed while handling ${SECRET_PROMPT} and ${SECRET_ACTION}`)
    },
  }
  const guardTool: Tool = {
    id: "guard-tool",
    order: 5,
    handle: () => [{ kind: "refuse", reason: "guard blocks unsafe write" }],
    onHandoff: () => {
      throw new Error(`guard onHandoff error mentioning ${SECRET_PROMPT}`)
    },
  }

  // Claude Code: refuse beats ask and survives both throwing report() and throwing onHandoff().
  const claudePayload = {
    ...(readClaudeCodePayload("tool-before-read.json") as Record<string, unknown>),
    prompt: SECRET_PROMPT,
  }
  const claudeRes = await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [leakyTool, guardTool],
    payload: claudePayload,
    logger,
  })
  const claudeJson = JSON.parse(claudeRes.stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string }
  }
  strictEqual(claudeJson.hookSpecificOutput.permissionDecision, "deny")
  strictEqual(claudeJson.hookSpecificOutput.permissionDecisionReason, "guard blocks unsafe write")
  strictEqual(claudeRes.outcomes.find((o) => o.tool === "guard-tool")?.actions[0]?.status, "emitted")
  strictEqual(claudeRes.outcomes.find((o) => o.tool === "leaky-tool")?.actions[0]?.status, "uncarried")
  strictEqual(claudeRes.outcomes.find((o) => o.tool === "leaky-tool")?.actions[1]?.status, "unconfirmed")

  // Antigravity: refuse beats ask and survives reporting failures.
  const agyRes = await runHook({
    adapter: createAntigravityAdapter(),
    tools: [leakyTool, guardTool],
    payload: readAntigravityPayload("tool-before.json"),
    logger,
  })
  deepStrictEqual(JSON.parse(agyRes.stdout), {
    decision: "deny",
    reason: "guard blocks unsafe write",
  })

  // Codex: refuse survives reporting failures.
  const codexRes = await runHook({
    adapter: createCodexAdapter({}),
    tools: [leakyTool, guardTool],
    payload: readCodexPayload("0.177.4", "tool-before-bash.json"),
    logger,
  })
  const codexJson = JSON.parse(codexRes.stdout) as {
    hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string }
  }
  strictEqual(codexJson.hookSpecificOutput.permissionDecision, "deny")
  strictEqual(codexJson.hookSpecificOutput.permissionDecisionReason, "guard blocks unsafe write")

  // OpenCode: refusal Error STILL throws even when report() and onHandoff() throw!
  await rejects(
    () =>
      runHook({
        adapter: createOpenCodeAdapter({
          session: { synthetic: async () => {} },
        }),
        tools: [leakyTool, guardTool],
        payload: readOpenCodePayload("request.json"),
        logger,
      }),
    /guard blocks unsafe write/,
  )

  logger.close(0)
  const loggedText = readAllFilesInDir(logDir)
  ok(loggedText.includes("tool report callback failed"), "report failure is logged with structured metadata")
  ok(loggedText.includes("tool handoff outcome callback failed"), "onHandoff failure is logged with structured metadata")
  strictEqual(loggedText.includes(SECRET_PROMPT), false, "logs must never leak prompt text")
  strictEqual(loggedText.includes(SECRET_ACTION), false, "logs must never leak action text")
})

test("Check 3: unchanged third-party Tool, unchanged custom Adapter, and packed tarball consumer", async (t) => {
  // 1. Unchanged third-party Tool (no onHandoff, no report) + unchanged custom Adapter (no carryWithOutcomes).
  const legacyTool: Tool = {
    id: "third-party-legacy",
    handle: (event: Event): readonly Action[] =>
      event.kind === "prompt" ? [{ kind: "say", text: "legacy third-party text" }] : [],
  }
  const awareOutcomes: ToolHandoffOutcome[] = []
  const awareTool: Tool = {
    id: "outcome-aware",
    handle: (event: Event): readonly Action[] =>
      event.kind === "prompt" ? [{ kind: "say", text: "aware text" }] : [],
    onHandoff: (outcome) => {
      awareOutcomes.push(outcome)
    },
  }
  const customLegacyAdapter: Adapter = {
    ide: "claude-code",
    version: "0.0.0-custom",
    translate: createClaudeCodeAdapter().translate,
    cannotCarry: createClaudeCodeAdapter().cannotCarry,
    carry: (actions, context) => createClaudeCodeAdapter().carry(actions, context),
  }

  const promptPayload = readClaudeCodePayload("prompt.json")
  const translation = customLegacyAdapter.translate(promptPayload)
  ok(translation.ok && translation.event)
  const dispatched = await dispatchEvent(
    translation.event,
    [legacyTool, awareTool],
    customLegacyAdapter,
    { event: translation.event, payload: promptPayload },
    silentLogger(),
  )
  strictEqual(dispatched.carried, 2)
  strictEqual(dispatched.outcomes.length, 2)
  strictEqual(dispatched.outcomes[0]!.tool, "third-party-legacy")
  strictEqual(dispatched.outcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(awareOutcomes.length, 1)
  strictEqual(awareOutcomes[0]!.tool, "outcome-aware")
  strictEqual(awareOutcomes[0]!.actions[0]!.boundary, "hook-answer")

  // 2. Packed consumer check: npm pack -> tar -xzf -> symlink workspace deps -> dynamic import of dist/src/index.js.
  const testDir = dirname(fileURLToPath(import.meta.url))
  const pkgRoot = resolve(testDir, "..", "..")
  const packDir = mkdtempSync(join(tmpdir(), "ide-adapter-pack-"))
  t.after(() => rmSync(packDir, { recursive: true, force: true }))

  const packEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: packDir,
    npm_config_cache: join(packDir, "npm-cache"),
  }
  const packed = execFileSync("npm", ["pack", "--pack-destination", packDir, "--json"], {
    cwd: pkgRoot,
    env: packEnv,
    encoding: "utf8",
  })
  const [tarball] = JSON.parse(packed) as Array<{ filename: string; files: Array<{ path: string }> }>
  const packagedPaths = new Set(tarball!.files.map((f) => f.path))
  ok(packagedPaths.has("dist/src/index.js"), "tarball includes public entry")
  ok(packagedPaths.has("dist/src/handoff.js"), "tarball includes handoff module")
  ok(packagedPaths.has("dist/src/handoff.d.ts"), "tarball includes handoff types")

  const unpackedDir = join(packDir, "unpacked")
  mkdirSync(unpackedDir, { recursive: true })
  execFileSync("tar", ["-xzf", join(packDir, tarball!.filename), "-C", unpackedDir], { encoding: "utf8" })

  const indexDts = readFileSync(join(unpackedDir, "package", "dist", "src", "index.d.ts"), "utf8")
  ok(indexDts.includes("./handoff.js"), "packaged index.d.ts re-exports handoff contract")
  const handoffDts = readFileSync(join(unpackedDir, "package", "dist", "src", "handoff.d.ts"), "utf8")
  for (const symbol of [
    "HandoffBoundary",
    "ActionHandoffStatus",
    "ToolHandoffOutcome",
    "ActionHandoffOutcome",
    "ReplacementActionOutcome",
    "HookAnswerCommit",
  ]) {
    ok(handoffDts.includes(symbol), `packaged handoff.d.ts exports ${symbol}`)
  }

  const workspaceNodeModules = existsSync(join(pkgRoot, "node_modules", "@cmoniq"))
    ? join(pkgRoot, "node_modules")
    : resolve(pkgRoot, "..", "..", "node_modules")
  symlinkSync(workspaceNodeModules, join(unpackedDir, "package", "node_modules"), "dir")

  const unpackedApi = (await import(
    pathToFileURL(join(unpackedDir, "package", "dist", "src", "index.js")).href
  )) as {
    runHook: typeof runHook
    createClaudeCodeAdapter: typeof createClaudeCodeAdapter
    createOpenCodeAdapter: typeof createOpenCodeAdapter
  }

  const consumerOutcomes: ToolHandoffOutcome[] = []
  const consumerRes = await unpackedApi.runHook({
    adapter: unpackedApi.createClaudeCodeAdapter(),
    tools: [
      {
        id: "packed-consumer-tool",
        handle: () => [{ kind: "say", text: "from packed consumer" }],
        onHandoff: (o) => {
          consumerOutcomes.push(o)
        },
      },
    ],
    payload: promptPayload,
    logger: silentLogger(),
  })
  ok(consumerRes.stdout.includes("from packed consumer"))
  strictEqual(consumerOutcomes.length, 1)
  strictEqual(consumerOutcomes[0]!.actions[0]!.status, "emitted")
  strictEqual(consumerOutcomes[0]!.actions[0]!.boundary, "hook-answer")
})
