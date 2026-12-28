import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"
import { createOpenCodeProgram, type OpenCodeProgramContext } from "../src/programs/opencode.js"
import { writeSessionEnv } from "../src/programs/claude-code-session-env.js"

test("the program of OpenCode asks the tools and carries the answer into the transcript", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const transcript: { sessionID: string; text: string }[] = []
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
      synthetic: (input: { sessionID: string; text: string }) => {
        transcript.push(input)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          // No event: the session publishes none in this test.
        },
      }),
    },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "test-tool",
    handle: (event: { kind: string }) =>
      event.kind === "prompt" ? [{ kind: "say", text: "the instruction" }] : [],
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  ok(hooks.has("prompt"), "the program registers the hook of the prompt")
  await hooks.get("prompt")!({ sessionID: "ses_1", prompt: { text: "the question" } })
  deepStrictEqual(transcript, [{ sessionID: "ses_1", text: "the instruction" }])
})

test("the program of OpenCode writes attached text back onto the tool result", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`session:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`tool:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "attach-tool",
    handle: (event: { kind: string }) =>
      event.kind === "tool.after" ? [{ kind: "attach", text: "countdown notice" }] : [],
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  const call = {
    sessionID: "ses_1",
    tool: "read",
    input: { path: "README.md" },
    result: { content: [{ type: "text", text: "file body" }] },
  }
  await hooks.get("tool:execute.after")!(call)
  deepStrictEqual(call.result.content, [
    { type: "text", text: "file body" },
    { type: "text", text: "countdown notice" },
  ])
})

test("the program of OpenCode hands the instruction of a compaction to the summarizer (SRQ-AIA-002)", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`tool:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "compaction-tool",
    handle: (event: { kind: string }) =>
      event.kind === "compaction.before"
        ? [{ kind: "inform-compaction", text: "keep the landmarks" }]
        : [],
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  const compaction = { sessionID: "ses_1", system: [] as { type: string; text: string }[] }
  await hooks.get("compaction")!(compaction)

  deepStrictEqual(compaction.system, [{ type: "text", text: "keep the landmarks" }])
  strictEqual(
    (compaction as { result?: unknown }).result,
    undefined,
    "the summary of the compaction is not written: OpenCode runs its own summarizer",
  )
})

test("the program of OpenCode forwards trigger-compaction to ctx.session.compact on prompt, tool.after, and idle session.end (SRQ-AIA-002)", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const compacted: { sessionID: string }[] = []
  let releaseIdle: (() => void) | undefined
  const idleReady = new Promise<void>((resolve) => {
    releaseIdle = resolve
  })
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
      compact: async (input: { sessionID: string }) => {
        compacted.push(input)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(`tool:${name}`, handler as (input: unknown) => Promise<void>)
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          await idleReady
          yield { type: "session.idle", data: { sessionID: "ses_compact_idle" } }
        },
      }),
    },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "compact-trigger-tool",
    handle: (event: { kind: string; reason?: string }) => {
      if (event.kind === "prompt") {
        return [{ kind: "trigger-compaction", reason: "context ceiling reached on prompt" }]
      }
      if (event.kind === "tool.after") {
        return [{ kind: "trigger-compaction", reason: "context ceiling reached after tool" }]
      }
      if (event.kind === "session.end" && event.reason === "idle") {
        return [{ kind: "trigger-compaction", reason: "context ceiling reached on idle" }]
      }
      return []
    },
  }

  const teardown = await createOpenCodeProgram(ctx, { tools: [tool as never] })
  try {
    await hooks.get("prompt")!({ sessionID: "ses_compact_prompt", prompt: { text: "continue" } })
    await hooks.get("tool:execute.after")!({
      sessionID: "ses_compact_tool",
      tool: "read",
      input: { path: "README.md" },
      result: { content: [{ type: "text", text: "body" }] },
    })
    releaseIdle?.()
    for (let attempt = 0; attempt < 50 && compacted.length < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    deepStrictEqual(compacted, [
      { sessionID: "ses_compact_prompt" },
      { sessionID: "ses_compact_tool" },
      { sessionID: "ses_compact_idle" },
    ])
  } finally {
    teardown()
  }
})

test("the program of OpenCode reads the events of the bus from their data", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const seen: string[] = []
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
    },
    tool: { hook: () => {} },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: "session.compaction.ended", data: { sessionID: "ses_1" } }
        },
      }),
    },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "bus-tool",
    handle: (event: { kind: string }) => {
      seen.push(event.kind)
      return []
    },
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  // The stream of the bus is read in the background: the test waits for the event.
  for (let attempt = 0; attempt < 50 && seen.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  deepStrictEqual(seen, ["compaction.after"])
})

test("the OpenCode interface plugin loads external tools from cmoniq-tools.json at runtime", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "opencode-plugin-runtime-"))
  const prevToolsFile = process.env.CMONIQ_TOOLS_FILE
  t.after(() => {
    if (prevToolsFile === undefined) delete process.env.CMONIQ_TOOLS_FILE
    else process.env.CMONIQ_TOOLS_FILE = prevToolsFile
    rmSync(dir, { recursive: true, force: true })
  })

  const modPath = join(dir, "runtime-tool.mjs")
  writeFileSync(
    modPath,
    `export function createRuntimeProbeTool() {
      return {
        id: "runtime-probe",
        handle: (event) => event.kind === "prompt" ? [{ kind: "say", text: "loaded-from-manifest" }] : [],
      }
    }\n`,
    "utf8",
  )
  const manifestPath = join(dir, "cmoniq-tools.json")
  writeFileSync(
    manifestPath,
    JSON.stringify({
      version: 1,
      tools: {
        "runtime-probe": {
          enabled: true,
          ideHooks: [{ id: "runtime-probe", entry: modPath, create: "createRuntimeProbeTool" }],
        },
      },
    }),
    "utf8",
  )
  process.env.CMONIQ_TOOLS_FILE = manifestPath

  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const transcript: { sessionID: string; text: string }[] = []
  const ctx = {
    session: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
      synthetic: (input: { sessionID: string; text: string }) => {
        transcript.push(input)
      },
    },
    tool: {
      hook: (name: string, handler: (input: never) => Promise<void>) => {
        hooks.set(name, handler as (input: unknown) => Promise<void>)
      },
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          // No bus events needed for this prompt dispatch test.
        },
      }),
    },
  } as unknown as OpenCodeProgramContext

  const pluginModule = (await import(
    `${new URL("../../programs/opencode/plugin.js", import.meta.url).href}?t=${Date.now()}`
  )) as { default: { setup: (c: OpenCodeProgramContext) => Promise<() => void> } }
  const teardown = await pluginModule.default.setup(ctx)
  try {
    ok(hooks.has("prompt"), "OpenCode plugin must register the prompt hook")
    await hooks.get("prompt")!({ sessionID: "ses_manifest", prompt: { text: "hello" } })
    ok(
      transcript.some((item) => item.sessionID === "ses_manifest" && item.text === "loaded-from-manifest"),
      "registered manifest tool must execute through programs/opencode/plugin.js",
    )
  } finally {
    teardown?.()
  }

  // Static negative boundary check: plugin does not hardcode rattorney.
  const source = readFileSync(new URL("../../programs/opencode/plugin.js", import.meta.url), "utf8")
  ok(!source.includes("createDefaultSessionContractTool"), "plugin does not hardcode rattorney")
  ok(pathToFileURL(modPath).href.startsWith("file://"))
})

test("the session of Claude Code names itself and its agentic IDE to the commit gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-env-"))
  const file = join(dir, "env")
  writeSessionEnv("ses_42", file)
  const content = readFileSync(file, "utf8")
  ok(content.includes("export RATTORNEY_SESSION_ID=ses_42"))
  ok(content.includes("export RATTORNEY_PROGRAM=claude-code"))
})

test("packed program entrypoints wire telemetry-usage, idePid, and Antigravity WSL cwd normalization (SRQ-AIA-021)", () => {
  const claudeHook = readFileSync(new URL("../../programs/claude-code/bin/agentic-ide-hook.mjs", import.meta.url), "utf8")
  const agyHook = readFileSync(new URL("../../programs/antigravity/scripts/agentic-ide-hook.mjs", import.meta.url), "utf8")
  const opencodePlugin = readFileSync(new URL("../../programs/opencode/plugin.js", import.meta.url), "utf8")

  for (const [label, source] of [
    ["claude-code", claudeHook],
    ["antigravity", agyHook],
    ["opencode", opencodePlugin],
  ]) {
    ok(source.includes("createTelemetryUsageTool"), `${label} program entrypoint must wire createTelemetryUsageTool`)
  }
  ok(claudeHook.includes("resolveIdePid"), "claude-code hook must resolve idePid")
  ok(agyHook.includes("resolveIdePid"), "antigravity hook must resolve idePid")
  ok(agyHook.includes("normalizeWorkspacePath"), "antigravity hook must normalize WSL workspace paths")
})
