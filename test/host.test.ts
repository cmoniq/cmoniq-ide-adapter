import { deepStrictEqual, equal, ok } from "node:assert"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { translateOpenCodePayload } from "../src/adapters/opencode-translate.js"
import type { ToolHost } from "../src/host.js"
import { createOpenCodeToolHost, type OpenCodeHostContext } from "../src/programs/opencode-host.js"
import { createOpenCodeProgram, type OpenCodeProgramContext } from "../src/programs/opencode.js"

test("the host of the tools resolves the directory of the session with the IDE", async () => {
  const asked: string[] = []
  const ctx: OpenCodeHostContext = {
    session: {
      get: async (input) => {
        asked.push(input.sessionID)
        return { projectID: "prj_1", location: { directory: "/worktrees/session-1" } }
      },
    },
  }

  const host = createOpenCodeToolHost(ctx, "/primary")
  equal(await host.resolveSessionDirectory("ses_1"), "/worktrees/session-1")
  deepStrictEqual(asked, ["ses_1"])
})

test("the host of the tools falls back to the directory of the server when the IDE cannot name the session", async () => {
  const withoutSession: OpenCodeHostContext = { session: {} }
  equal(await createOpenCodeToolHost(withoutSession, "/primary").resolveSessionDirectory("ses_1"), "/primary")

  const failing: OpenCodeHostContext = {
    session: {
      get: async () => {
        throw new Error("the session is gone")
      },
    },
  }
  equal(await createOpenCodeToolHost(failing, "/primary").resolveSessionDirectory("ses_1"), "/primary")

  const empty: OpenCodeHostContext = { session: { get: async () => undefined } }
  equal(await createOpenCodeToolHost(empty, "/primary").resolveSessionDirectory("ses_1"), "/primary")
})

test("the host of the tools carries the MCP servers of the IDE", async () => {
  const servers: { name: string; config: Record<string, unknown> }[] = []
  let reloaded = 0
  const ctx: OpenCodeHostContext = {
    session: {},
    mcp: {
      transform: async (callback) => {
        callback({ set: (name, config) => servers.push({ name, config }) })
      },
      reload: async () => {
        reloaded += 1
      },
    },
  }

  const host = createOpenCodeToolHost(ctx, "/primary")
  ok(host.mcp, "the host carries the MCP servers of the IDE")
  await host.mcp.transform((editor) => editor.set("redmine-mcp-server", { type: "local" }))
  await host.mcp.reload()
  deepStrictEqual(servers, [{ name: "redmine-mcp-server", config: { type: "local" } }])
  equal(reloaded, 1)
})

test("the host of the tools has no MCP servers when the IDE carries none", () => {
  equal(createOpenCodeToolHost({ session: {} }, "/primary").mcp, undefined)
})

test("the program of OpenCode hands the host to every tool", async () => {
  const hosts: ToolHost[] = []
  const ctx = {
    session: {
      hook: () => {},
      get: async () => ({ location: { directory: "/worktrees/session-1" } }),
    },
    tool: { hook: () => {} },
  } as unknown as OpenCodeProgramContext

  const tool = {
    id: "test-tool",
    attach: (host: ToolHost) => hosts.push(host),
    handle: () => [],
  }

  await createOpenCodeProgram(ctx, { tools: [tool as never] })
  equal(hosts.length, 1, "the tool is given the host")
  equal(hosts[0].ide, "opencode")
  equal(await hosts[0].resolveSessionDirectory("ses_1"), "/worktrees/session-1")
})

test("the host of the tools reads session messages and fails soft when context throws", async () => {
  const sample = [{ type: "assistant", text: "final answer" }]
  const host = createOpenCodeToolHost(
    { session: { context: async () => sample } },
    "/primary",
  )
  ok(host.readSessionMessages, "host exposes readSessionMessages when ctx.session.context exists")
  deepStrictEqual(await host.readSessionMessages("ses_1"), sample)

  const failing = createOpenCodeToolHost(
    {
      session: {
        context: async () => {
          throw new Error("boom")
        },
      },
    },
    "/primary",
  )
  equal(await failing.readSessionMessages?.("ses_1"), undefined)
  equal(createOpenCodeToolHost({ session: {} }, "/primary").readSessionMessages, undefined)
})

test("the host of the tools sends synthetic program prompts stamped with origin=program", async () => {
  const sent: Array<{ sessionID: string; text: string; metadata?: Record<string, unknown> }> = []
  const host = createOpenCodeToolHost(
    {
      session: {
        synthetic: async (input) => {
          sent.push(input)
        },
      },
    },
    "/primary",
  )
  ok(host.sendProgramPrompt, "host exposes sendProgramPrompt when ctx.session.synthetic exists")
  await host.sendProgramPrompt({
    sessionId: "ses_1",
    text: "repair compliance",
    metadata: { harness: "request-contract", instruction: "contract-compliance-repair" },
  })
  equal(sent.length, 1)
  equal(sent[0].sessionID, "ses_1")
  equal(sent[0].text, "repair compliance")
  deepStrictEqual(sent[0].metadata, {
    harness: "request-contract",
    instruction: "contract-compliance-repair",
    origin: "program",
  })

  // Prove the stamped metadata translates as a program prompt, never as a user prompt.
  const translated = translateOpenCodePayload({
    kind: "prompt",
    payload: {
      sessionID: sent[0].sessionID,
      prompt: { text: sent[0].text },
      metadata: sent[0].metadata,
    },
  })
  equal(translated.ok, true)
  if (translated.ok && translated.event?.kind === "prompt") {
    equal(translated.event.origin, "program")
  }
  equal(createOpenCodeToolHost({ session: {} }, "/primary").sendProgramPrompt, undefined)
})

test("OpenCode host lists configured MCP servers from opencode.json (SRQ-AIA-018)", async () => {
  const home = mkdtempSync(join(tmpdir(), "host-opencode-mcp-"))
  try {
    const configHome = join(home, ".config")
    const opencodeFile = join(configHome, "opencode", "opencode.json")
    mkdirSync(dirname(opencodeFile), { recursive: true })
    writeFileSync(
      opencodeFile,
      JSON.stringify({
        mcp: {
          servers: {
            rattorney: { type: "local", command: ["rattorney", "mcp"] },
            "alpha-server": { type: "local", command: ["alpha"] },
          },
        },
      }),
      "utf8",
    )
    const host = createOpenCodeToolHost({ session: {} }, "/primary", {
      HOME: home,
      XDG_CONFIG_HOME: configHome,
    })
    deepStrictEqual(await host.listMcpServers?.(), ["alpha-server", "rattorney"])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
