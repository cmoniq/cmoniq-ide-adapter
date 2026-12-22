import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { writeCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import {
  clearRuntimeToggleCache,
  createLifecycleEventsTool,
  createOpenCodeProgram,
  HOOK_DAEMON_PROTOCOL_VERSION,
  hookDaemonSocketPathForEnv,
  pickForwardedEnv,
  sendHookToDaemon,
  setupSessionWorktree,
  startHookDaemon,
  type Logger,
  type OpenCodeProgramContext,
  type SessionWorktreePort,
} from "../src/index.js"

const DIST_INDEX_PATH = fileURLToPath(new URL("../src/index.js", import.meta.url))
const DIST_INDEX_URL = pathToFileURL(DIST_INDEX_PATH).href

function makeLogger(): Logger {
  return {
    warn: () => {},
    info: () => {},
    debug: () => {},
    error: () => {},
    outcomeLine: () => ({ set: () => {}, end: () => {} }),
  } as unknown as Logger
}

function makeScratch() {
  const dir = mkdtempSync(join(tmpdir(), "ide-oc-hd-toggles-"))
  const toolsFile = join(dir, "cmoniq-tools.json")
  const env: NodeJS.ProcessEnv = {
    HOME: join(dir, "home"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_STATE_HOME: join(dir, "state"),
    CMONIQ_TOOLS_FILE: toolsFile,
  }
  mkdirSync(env.HOME!, { recursive: true })
  return {
    dir,
    toolsFile,
    env,
    cleanup: () => {
      clearRuntimeToggleCache()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

test("OpenCode built-in lifecycle-events-logging and session-worktree bus handlers respect live toggles without reload", async () => {
  const scratch = makeScratch()
  try {
    writeCmoniqToolsRegistry(scratch.toolsFile, { version: 1, enabled: true, tools: {} })
    const logPath = join(scratch.dir, "opencode-lifecycle.log")

    const busQueue: Array<{ type: string; data?: unknown; id?: string }> = []
    let notifyBus: (() => void) | undefined
    const pushEvent = (evt: { type: string; data?: unknown; id?: string }) => {
      busQueue.push(evt)
      notifyBus?.()
      notifyBus = undefined
    }

    const ctx = {
      session: { hook: () => {}, synthetic: async () => {} },
      tool: { hook: () => {} },
      event: {
        subscribe: ({ signal }: { signal?: AbortSignal } = {}) => ({
          async *[Symbol.asyncIterator]() {
            while (!signal?.aborted) {
              if (busQueue.length === 0) {
                await new Promise<void>((resolve) => {
                  notifyBus = resolve
                  signal?.addEventListener("abort", () => resolve(), { once: true })
                })
                continue
              }
              yield busQueue.shift()!
            }
          },
        }),
      },
      location: { directory: scratch.dir },
    } as unknown as OpenCodeProgramContext

    const stop = await createOpenCodeProgram(ctx, {
      tools: [createLifecycleEventsTool({ logPath, activityPath: null })],
      logger: makeLogger(),
      env: scratch.env,
    })

    const waitLines = async (count: number) => {
      for (let i = 0; i < 60; i += 1) {
        if (existsSync(logPath)) {
          const lines = readFileSync(logPath, "utf8").split("\n").filter(Boolean)
          if (lines.length >= count) return lines
        }
        await new Promise((r) => setTimeout(r, 15))
      }
      return existsSync(logPath) ? readFileSync(logPath, "utf8").split("\n").filter(Boolean) : []
    }

    try {
      pushEvent({ type: "session.created", data: { sessionID: "s1" }, id: "toggle-e1" })
      assert.equal((await waitLines(1)).length, 1)

      // Toggle OpenCode off live -> bus event must NOT write to lifecycle log.
      writeCmoniqToolsRegistry(scratch.toolsFile, {
        version: 1,
        ides: { opencode: { enabled: false } },
        tools: {},
      })
      pushEvent({ type: "session.idle", data: { sessionID: "s1" }, id: "toggle-e2" })
      await new Promise((r) => setTimeout(r, 80))
      assert.equal(readFileSync(logPath, "utf8").split("\n").filter(Boolean).length, 1)

      // Toggle back on live -> next bus event immediately logs again without reload.
      writeCmoniqToolsRegistry(scratch.toolsFile, {
        version: 1,
        ides: { opencode: { enabled: true } },
        tools: {},
      })
      pushEvent({ type: "session.compaction.ended", data: { sessionID: "s1" }, id: "toggle-e3" })
      assert.equal((await waitLines(2)).length, 2)
    } finally {
      stop()
    }

    // Verify setupSessionWorktree gates bus cleanup on live toggles (sessionGet never called while off).
    const repoDir = join(scratch.dir, "fake-repo")
    mkdirSync(join(repoDir, ".rattorney"), { recursive: true })
    writeFileSync(join(repoDir, ".rattorney", "worktree.json"), "{}\n", "utf8")
    execFileSync("git", ["init", "-q"], { cwd: repoDir })

    let sessionGetCalls = 0
    const wtQueue: Array<{ type: string; data?: unknown; id?: string }> = []
    let notifyWt: (() => void) | undefined
    const pushWt = (evt: { type: string; data?: unknown; id?: string }) => {
      wtQueue.push(evt)
      notifyWt?.()
      notifyWt = undefined
    }
    const port: SessionWorktreePort = {
      canonicalDirectory: repoDir,
      moveHint: "move",
      async sessionGet() {
        sessionGetCalls += 1
        return undefined
      },
      async sessionMove() {},
      async sessionTell() {},
      async registerStrategy() {},
      async refreshProject() {},
      subscribe(signal) {
        return {
          async *[Symbol.asyncIterator]() {
            while (!signal.aborted) {
              if (wtQueue.length === 0) {
                await new Promise<void>((resolve) => {
                  notifyWt = resolve
                  signal.addEventListener("abort", () => resolve(), { once: true })
                })
                continue
              }
              yield wtQueue.shift()!
            }
          },
        }
      },
    }

    writeCmoniqToolsRegistry(scratch.toolsFile, { version: 1, enabled: false, tools: {} })
    const wtSetup = setupSessionWorktree(port, { ide: "opencode", env: scratch.env })
    await wtSetup.ready
    try {
      pushWt({ type: "session.idle", data: { sessionID: "s-wt-1" }, id: "wt-e1" })
      await new Promise((r) => setTimeout(r, 80))
      assert.equal(sessionGetCalls, 0, "session-worktree cleanup is muted while Cmoniq is off")

      writeCmoniqToolsRegistry(scratch.toolsFile, { version: 1, enabled: true, tools: {} })
      pushWt({ type: "session.idle", data: { sessionID: "s-wt-1" }, id: "wt-e2" })
      for (let i = 0; i < 40 && sessionGetCalls === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 15))
      }
      assert.equal(sessionGetCalls, 1, "session-worktree cleanup resumes immediately once re-enabled")
    } finally {
      wtSetup.close()
    }
  } finally {
    scratch.cleanup()
  }
})

test("warm hook daemon forwards CMONIQ_DISABLED=1 immediately and invalidates when cmoniq-tools.json changes", async () => {
  const scratch = makeScratch()
  try {
    const modPath = join(scratch.dir, "daemon-tool.mjs")
    writeFileSync(
      modPath,
      `export const createSample = () => ({ id: "sample", handle: () => [{ kind: "say", text: "active-daemon" }] })`,
      "utf8",
    )
    writeCmoniqToolsRegistry(scratch.toolsFile, {
      version: 1,
      tools: { sample: { ideHooks: [{ id: "sample", entry: modPath, create: "createSample" }] } },
    })
    const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, scratch.env)
    const daemon = await startHookDaemon({
      socketPath,
      modulePath: DIST_INDEX_PATH,
      adapterFactory: "createClaudeCodeAdapter",
      env: scratch.env,
      idleTimeoutMs: 5000,
    })
    try {
      const basePayload = { hook_event_name: "UserPromptSubmit", session_id: "s-hd", prompt: "hi", cwd: scratch.dir }

      const active = await sendHookToDaemon(socketPath, {
        protocol: HOOK_DAEMON_PROTOCOL_VERSION,
        adapterFactory: "createClaudeCodeAdapter",
        moduleUrl: DIST_INDEX_URL,
        payload: basePayload,
        cwd: scratch.dir,
        clientPid: process.pid,
        clientPpid: process.ppid,
        env: pickForwardedEnv(scratch.env),
      })
      assert.equal(active.status, "answered")
      assert.match(active.stdout, /active-daemon/)

      const disabledEnv = { ...scratch.env, CMONIQ_DISABLED: "1" }
      const muted = await sendHookToDaemon(socketPath, {
        protocol: HOOK_DAEMON_PROTOCOL_VERSION,
        adapterFactory: "createClaudeCodeAdapter",
        moduleUrl: DIST_INDEX_URL,
        payload: basePayload,
        cwd: scratch.dir,
        clientPid: process.pid,
        clientPpid: process.ppid,
        env: pickForwardedEnv(disabledEnv),
      })
      assert.equal(muted.status, "answered")
      assert.equal(muted.stdout, "")

      // Editing cmoniq-tools.json invalidates the warm daemon cleanly.
      writeCmoniqToolsRegistry(scratch.toolsFile, {
        version: 1,
        enabled: false,
        tools: { sample: { ideHooks: [{ id: "sample", entry: modPath, create: "createSample" }] } },
      })
      const afterEdit = await sendHookToDaemon(socketPath, {
        protocol: HOOK_DAEMON_PROTOCOL_VERSION,
        adapterFactory: "createClaudeCodeAdapter",
        moduleUrl: DIST_INDEX_URL,
        payload: basePayload,
        cwd: scratch.dir,
        clientPid: process.pid,
        clientPpid: process.ppid,
        env: pickForwardedEnv(scratch.env),
      })
      assert.equal(afterEdit.status, "stale")
    } finally {
      await daemon.stop()
    }
  } finally {
    scratch.cleanup()
  }
})
