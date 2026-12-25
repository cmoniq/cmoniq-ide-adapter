import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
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

test("the program of OpenCode forwards trigger-compaction to ctx.session.compact (SRQ-AIA-002)", async () => {
  const hooks = new Map<string, (input: unknown) => Promise<void>>()
  const compacted: { sessionID: string }[] = []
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
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "compact-trigger-tool",
    handle: (event: { kind: string }) =>
      event.kind === "prompt"
        ? [{ kind: "trigger-compaction", reason: "context ceiling reached" }]
        : [],
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  await hooks.get("prompt")!({ sessionID: "ses_compact_1", prompt: { text: "continue" } })
  deepStrictEqual(compacted, [{ sessionID: "ses_compact_1" }])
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

test("the OpenCode interface plugin loads external tools from cmoniq-tools.json", () => {
  const source = readFileSync(
    new URL("../../programs/opencode/plugin.js", import.meta.url),
    "utf8",
  )
  ok(source.includes("loadRegisteredIdeTools"), "plugin loads external tools from cmoniq-tools.json")
  ok(!source.includes("createDefaultSessionContractTool"), "plugin does not hardcode rattorney")
})

test("the session of Claude Code names itself to the commit gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-env-"))
  const file = join(dir, "env")
  writeSessionEnv("ses_42", file)
  ok(readFileSync(file, "utf8").includes("export RATTORNEY_SESSION_ID=ses_42"))
})
