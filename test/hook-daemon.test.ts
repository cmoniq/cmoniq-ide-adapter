import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  HOOK_DAEMON_PROTOCOL_VERSION,
  hookDaemonSocketPathForEnv,
  installIdePlugin,
  interactiveActivityPath,
  lifecycleEventsLogPath,
  pickForwardedEnv,
  pluginSlotRoot,
  sendHookToDaemon,
  startHookDaemon,
} from "../src/index.js"

const DIST_INDEX_PATH = fileURLToPath(new URL("../src/index.js", import.meta.url))
const DIST_INDEX_URL = pathToFileURL(DIST_INDEX_PATH).href

interface DaemonFixture {
  readonly root: string
  readonly workspace: string
  readonly toolsFile: string
  readonly toolModule: string
  readonly env: NodeJS.ProcessEnv
  readonly cleanup: () => void
}

function makeFixture(toolBody: string, options: { batchTaskId?: string } = {}): DaemonFixture {
  const root = mkdtempSync(join(tmpdir(), "ide-hd-"))
  const home = join(root, "home")
  const workspace = join(root, "ws")
  const stateDir = join(root, "state")
  const configDir = join(root, "config")
  const toolsFile = join(configDir, "cmoniq", "cmoniq-tools.json")
  const toolModule = join(root, "sample-tool.mjs")
  mkdirSync(home, { recursive: true })
  mkdirSync(workspace, { recursive: true })
  mkdirSync(join(configDir, "cmoniq"), { recursive: true })
  writeFileSync(toolModule, toolBody, "utf8")
  writeFileSync(
    toolsFile,
    JSON.stringify({
      version: 1,
      tools: { sample: { ideHooks: [{ id: "sample", entry: toolModule, create: "createSampleTool" }] } },
    }),
    "utf8",
  )
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: configDir,
    XDG_STATE_HOME: stateDir,
    CMONIQ_TOOLS_FILE: toolsFile,
    CMONIQ_HOOK_DAEMON_IDLE_MS: "1500",
  }
  // The heartbeat of the D6 protocol belongs to a session a person watches, so the batch task
  // of the machine must not decide what the daemon writes: the test states it.
  delete env.TASKYBARA_TASK_ID
  if (options.batchTaskId !== undefined) env.TASKYBARA_TASK_ID = options.batchTaskId
  return {
    root,
    workspace,
    toolsFile,
    toolModule,
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

test("warm hook daemon preserves PreToolUse, PostToolUse, SessionStart env, lifecycle log, and D6 heartbeat", async () => {
  // The heartbeat of the interactive work is written outside a batch task only, so the variable
  // of the batch task must not reach the daemon: the suite runs inside a batch task as well,
  // and the heartbeat the test asks for would never be written there.
  const batchTaskId = process.env.TASKYBARA_TASK_ID
  delete process.env.TASKYBARA_TASK_ID
  const fix = makeFixture(`
export function createSampleTool() {
  let seen = 0
  return {
    id: "sample",
    handle(event) {
      seen += 1
      if (event.kind === "tool.before" && event.tool === "Edit") {
        return [{ kind: "refuse", reason: "blocked by warm daemon #" + seen }]
      }
      if (event.kind === "tool.after" && event.tool === "Read") {
        return [{ kind: "attach", text: "post-read warning #" + seen }]
      }
      return []
    },
  }
}
`)
  const claudeEnvFile = join(fix.root, "claude-session.env")
  const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, fix.env)
  const daemon = await startHookDaemon({
    socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 5000,
  })
  try {
    const reqEnv = { ...pickForwardedEnv(fix.env), CLAUDE_ENV_FILE: claudeEnvFile }
    const startRes = await sendHookToDaemon(socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "SessionStart", session_id: "ses_warm_1", cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: reqEnv,
    })
    assert.equal(startRes.status, "answered")
    assert.match(readFileSync(claudeEnvFile, "utf8"), /RATTORNEY_SESSION_ID=.*ses_warm_1/)

    const denyRes = await sendHookToDaemon(socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "PreToolUse", session_id: "ses_warm_1", tool_name: "Edit", tool_input: { file_path: join(fix.workspace, "a.ts") }, cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: reqEnv,
    })
    assert.equal(denyRes.status, "answered")
    assert.match(denyRes.stdout, /permissionDecision.*deny/)
    assert.match(denyRes.stdout, /blocked by warm daemon/)

    const attachRes = await sendHookToDaemon(socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: {
        hook_event_name: "PostToolUse",
        session_id: "ses_warm_1",
        tool_name: "Read",
        tool_input: { file_path: join(fix.workspace, "a.ts") },
        tool_response: "file content",
        cwd: fix.workspace,
      },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: reqEnv,
    })
    assert.equal(attachRes.status, "answered")
    assert.match(attachRes.stdout, /post-read warning/)

    // Lifecycle log and D6 heartbeat both recorded through the warm daemon.
    const log = readFileSync(lifecycleEventsLogPath(fix.env), "utf8")
    assert.match(log, /ide=claude-code kind=tool\.before session_id=ses_warm_1 tool=Edit/)
    assert.match(log, /ide=claude-code kind=tool\.after session_id=ses_warm_1 tool=Read/)
    assert.equal(existsSync(interactiveActivityPath(fix.env)), true)

    // Warm round-trips are fast (<50ms, typically <5ms).
    const t0 = performance.now()
    const fastRes = await sendHookToDaemon(socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "PreToolUse", session_id: "ses_warm_1", tool_name: "Read", tool_input: { file_path: join(fix.workspace, "a.ts") }, cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: reqEnv,
    })
    const elapsedMs = performance.now() - t0
    assert.equal(fastRes.status, "answered")
    assert.ok(elapsedMs < 100, `expected warm socket round-trip < 100ms, got ${elapsedMs.toFixed(1)}ms`)
  } finally {
    await daemon.stop()
    fix.cleanup()
    if (batchTaskId === undefined) delete process.env.TASKYBARA_TASK_ID
    else process.env.TASKYBARA_TASK_ID = batchTaskId
  }
})

test("warm hook daemon writes no D6 heartbeat while a batch task runs", async () => {
  const fix = makeFixture(`export const createSampleTool = () => ({ id: "sample", handle: () => [] })`, {
    batchTaskId: "t-batch-1",
  })
  const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, fix.env)
  const daemon = await startHookDaemon({
    socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 5000,
  })
  try {
    const res = await sendHookToDaemon(socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "UserPromptSubmit", session_id: "ses_batch_1", prompt: "hi", cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: pickForwardedEnv(fix.env),
    })
    assert.equal(res.status, "answered")
    // The lifecycle of the session is logged, the heartbeat of an interactive session is not.
    assert.match(readFileSync(lifecycleEventsLogPath(fix.env), "utf8"), /ide=claude-code kind=prompt session_id=ses_batch_1/)
    assert.equal(existsSync(interactiveActivityPath(fix.env)), false)
  } finally {
    await daemon.stop()
    fix.cleanup()
  }
})

test("warm hook daemon invalidates automatically when registered tool changes and auto-exits when idle", async () => {
  const fix = makeFixture(`export const createSampleTool = () => ({ id: "sample", handle: () => [{ kind: "say", text: "v1" }] })`)
  const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, fix.env)
  let resolveStaleShutdown!: (reason: string) => void
  const staleShutdown = new Promise<string>((resolve) => {
    resolveStaleShutdown = resolve
  })
  const daemon = await startHookDaemon({
    socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 5000,
    onShutdown: (reason) => {
      resolveStaleShutdown(reason)
    },
  })
  try {
    const req = {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "hi", cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: pickForwardedEnv(fix.env),
    } as const
    const r1 = await sendHookToDaemon(socketPath, req)
    assert.equal(r1.status, "answered")
    assert.match(r1.stdout, /v1/)

    // Mutate registered tool file -> next call receives stale and daemon shuts down.
    writeFileSync(fix.toolModule, `export const createSampleTool = () => ({ id: "sample", handle: () => [{ kind: "say", text: "v2-updated" }] })`, "utf8")
    const r2 = await sendHookToDaemon(socketPath, req)
    assert.equal(r2.status, "stale")
    const shutdownReason = await staleShutdown
    assert.equal(shutdownReason, "stale")
    assert.equal(existsSync(socketPath), false)
  } finally {
    await daemon.stop()
  }

  // Idle auto-shutdown removes socket and invokes callback cleanly.
  let resolveIdleShutdown!: (reason: string) => void
  const idleShutdown = new Promise<string>((resolve) => {
    resolveIdleShutdown = resolve
  })
  await startHookDaemon({
    socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 50,
    onShutdown: (reason) => {
      resolveIdleShutdown(reason)
    },
  })
  assert.equal(await idleShutdown, "idle")
  assert.equal(existsSync(socketPath), false)
  fix.cleanup()
})

test("generated Claude Code slot script lazily starts warm daemon, serves subsequent hooks warmly, and respects CMONIQ_HOOK_DAEMON=off", async () => {
  const fix = makeFixture(`
const marker = process.pid
export const createSampleTool = () => ({
  id: "sample",
  handle(event) {
    if (event.kind === "prompt") return [{ kind: "say", text: "daemon-pid=" + marker }]
    return []
  },
})
`)
  try {
    installIdePlugin({ env: fix.env, ides: ["claude-code"], modulePath: DIST_INDEX_PATH, registerWithIde: false })
    const script = join(pluginSlotRoot("claude-code", fix.env), "bin", "agentic-ide-hook.mjs")
    const payload = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s_e2e", prompt: "hello", cwd: fix.workspace })

    // First call runs cold and lazily spawns warm daemon (spawnSync returns immediately).
    const first = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.stdout, /daemon-pid=/)

    // Wait briefly for detached daemon to bind socket, then make two consecutive calls and confirm same warm daemon PID!
    const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, fix.env)
    for (let i = 0; i < 40 && !existsSync(socketPath); i += 1) {
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.equal(existsSync(socketPath), true, "lazy background daemon bound its socket")

    const warm1 = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
    const warm2 = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
    assert.equal(warm1.status, 0, warm1.stderr)
    assert.equal(warm2.status, 0, warm2.stderr)
    const pid1 = /daemon-pid=(\d+)/.exec(warm1.stdout)?.[1]
    const pid2 = /daemon-pid=(\d+)/.exec(warm2.stdout)?.[1]
    assert.ok(pid1 && pid2 && pid1 === pid2, `both warm calls served by same daemon process (${pid1} vs ${pid2})`)

    // Explicit opt-out CMONIQ_HOOK_DAEMON=off bypasses the daemon and runs directly cold.
    const coldOptOut = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: payload,
      env: { ...fix.env, CMONIQ_HOOK_DAEMON: "off" },
    })
    assert.equal(coldOptOut.status, 0, coldOptOut.stderr)
    const optOutPid = /daemon-pid=(\d+)/.exec(coldOptOut.stdout)?.[1]
    assert.ok(optOutPid && optOutPid !== pid1, "CMONIQ_HOOK_DAEMON=off bypassed warm daemon")

    // Shut down the detached daemon promptly instead of waiting out the full idle timeout.
    try {
      process.kill(Number(pid1), "SIGTERM")
    } catch {
      // Daemon already exited.
    }
    for (let i = 0; i < 40 && existsSync(socketPath); i += 1) {
      await new Promise((r) => setTimeout(r, 15))
    }
  } finally {
    fix.cleanup()
  }
})

test("warm hook daemon serializes concurrent parallel requests across distinct workspaces without cwd races", async () => {
  const fix = makeFixture(`
export const createSampleTool = () => ({
  id: "sample",
  handle(event) {
    if (event.kind === "prompt") return [{ kind: "say", text: "cwd=" + process.cwd() }]
    return []
  },
})
`)
  const wsA = join(fix.root, "ws-a")
  const wsB = join(fix.root, "ws-b")
  mkdirSync(wsA, { recursive: true })
  mkdirSync(wsB, { recursive: true })
  const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, fix.env)
  const daemon = await startHookDaemon({
    socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 5000,
  })
  try {
    const fire = (ws: string, sid: string) =>
      sendHookToDaemon(socketPath, {
        protocol: HOOK_DAEMON_PROTOCOL_VERSION,
        adapterFactory: "createClaudeCodeAdapter",
        moduleUrl: DIST_INDEX_URL,
        payload: { hook_event_name: "UserPromptSubmit", session_id: sid, prompt: "hi", cwd: ws },
        cwd: ws,
        clientPid: process.pid,
        clientPpid: process.ppid,
        env: pickForwardedEnv(fix.env),
      })
    const results = await Promise.all([fire(wsA, "s1"), fire(wsB, "s2"), fire(wsA, "s3"), fire(wsB, "s4")])
    assert.equal(results.every((r) => r.status === "answered"), true)
    assert.match(results[0].status === "answered" ? results[0].stdout : "", new RegExp(wsA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.match(results[1].status === "answered" ? results[1].stdout : "", new RegExp(wsB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.match(results[2].status === "answered" ? results[2].stdout : "", new RegExp(wsA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    assert.match(results[3].status === "answered" ? results[3].stdout : "", new RegExp(wsB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
  } finally {
    await daemon.stop()
    fix.cleanup()
  }
})
