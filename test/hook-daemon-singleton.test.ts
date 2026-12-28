import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import {
  HOOK_DAEMON_PROTOCOL_VERSION,
  hookDaemonSocketPathForEnv,
  installIdePlugin,
  pickForwardedEnv,
  pluginSlotRoot,
  sendHookToDaemon,
  startHookDaemon,
} from "../src/index.js"

const DIST_INDEX_PATH = fileURLToPath(new URL("../src/index.js", import.meta.url))
const DIST_INDEX_URL = pathToFileURL(DIST_INDEX_PATH).href
const CLI_DAEMON_PATH = fileURLToPath(new URL("../src/hook-daemon/cli-daemon.js", import.meta.url))

interface Fixture {
  readonly root: string
  readonly workspace: string
  readonly env: NodeJS.ProcessEnv
  readonly socketPath: string
  readonly lockPath: string
  readonly cleanup: () => void
}

function makeFixture(toolBody: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), "ide-hd-single-"))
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
    CMONIQ_HOOK_DAEMON_IDLE_MS: "10000",
  }
  delete env.TASKYBARA_TASK_ID
  const socketPath = hookDaemonSocketPathForEnv("createClaudeCodeAdapter", DIST_INDEX_URL, env)
  return {
    root,
    workspace,
    env,
    socketPath,
    lockPath: `${socketPath}.lock`,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPERM") return false
  }
  if (process.platform === "linux") {
    try {
      if (/^State:\s*Z\b/m.test(readFileSync(`/proc/${pid}/status`, "utf8"))) return false
    } catch {
      // Ignore if /proc is unavailable.
    }
  }
  return true
}

async function waitFor(check: () => boolean, timeoutMs = 4000, stepMs = 25): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return true
    await new Promise((r) => setTimeout(r, stepMs))
  }
  return check()
}

test("concurrent cli-daemon startups for the same socket keep exactly one live daemon process", async (t) => {
  const fix = makeFixture(`export const createSampleTool = () => ({ id: "sample", handle: () => [{ kind: "say", text: "ok-" + process.pid }] })`)
  const children: Array<{ pid: number; exited: boolean; code: number | null }> = []
  t.after(async () => {
    for (const c of children) {
      if (!c.exited && c.pid > 0) {
        try { process.kill(c.pid, "SIGKILL") } catch { /* already gone */ }
      }
    }
    fix.cleanup()
  })

  for (let i = 0; i < 8; i += 1) {
    const child = spawn(
      process.execPath,
      [CLI_DAEMON_PATH, "--socket", fix.socketPath, "--module", DIST_INDEX_PATH, "--adapter", "createClaudeCodeAdapter"],
      { cwd: fix.root, env: fix.env, stdio: "ignore" },
    )
    const entry = { pid: child.pid ?? 0, exited: false, code: null as number | null }
    children.push(entry)
    child.once("exit", (code) => {
      entry.exited = true
      entry.code = code
    })
  }

  // Wait for the winning daemon to bind and for all losing racers to exit cleanly.
  const settled = await waitFor(
    () => existsSync(fix.socketPath) && children.filter((c) => !c.exited).length <= 1,
    5000,
  )
  const alive = children.filter((c) => !c.exited)
  assert.equal(settled, true, `expected 1 winner and 7 clean exits, still alive: ${alive.length}`)
  assert.equal(alive.length, 1, `expected exactly 1 live daemon, got ${alive.length}`)
  for (const loser of children.filter((c) => c.exited)) {
    assert.equal(loser.code, 0, `losing cli-daemon racer must exit 0, got ${loser.code}`)
  }

  // The surviving singleton answers hook requests with its own PID.
  const res = await sendHookToDaemon(fix.socketPath, {
    protocol: HOOK_DAEMON_PROTOCOL_VERSION,
    adapterFactory: "createClaudeCodeAdapter",
    moduleUrl: DIST_INDEX_URL,
    payload: { hook_event_name: "UserPromptSubmit", session_id: "s_race", prompt: "hi", cwd: fix.workspace },
    cwd: fix.workspace,
    clientPid: process.pid,
    clientPpid: process.ppid,
    env: pickForwardedEnv(fix.env),
  })
  assert.equal(res.status, "answered")
  assert.match(res.stdout, new RegExp(`ok-${alive[0].pid}\\b`))

  // SIGTERM shuts down the singleton and removes both socket and lockfile.
  process.kill(alive[0].pid, "SIGTERM")
  assert.equal(await waitFor(() => alive[0].exited && !existsSync(fix.socketPath) && !existsSync(fix.lockPath), 3000), true)
})

test("idle shutdown never unlinks a replacement socket file owned by a different inode", async (t) => {
  const fix = makeFixture(`export const createSampleTool = () => ({ id: "sample", handle: () => [] })`)
  t.after(() => fix.cleanup())

  let resolveIdle!: (reason: string) => void
  const idleDone = new Promise<string>((resolve) => {
    resolveIdle = resolve
  })
  await startHookDaemon({
    socketPath: fix.socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 120,
    onShutdown: (reason) => resolveIdle(reason),
  })
  assert.equal(existsSync(fix.socketPath), true)

  // Replace socketPath with a distinct file/inode (simulating a newer daemon taking over).
  unlinkSync(fix.socketPath)
  writeFileSync(fix.socketPath, "replacement-inode", "utf8")

  assert.equal(await idleDone, "idle")
  assert.equal(existsSync(fix.socketPath), true, "exiting daemon must not unlink a newer socket inode")
  assert.equal(readFileSync(fix.socketPath, "utf8"), "replacement-inode")
})

test("startHookDaemon refuses a duplicate while a live lock owner exists and reclaims a dead PID lock", async (t) => {
  const fix = makeFixture(`export const createSampleTool = () => ({ id: "sample", handle: () => [{ kind: "say", text: "singleton" }] })`)
  t.after(() => fix.cleanup())

  // Obtain a guaranteed-dead PID by running a trivial exited child.
  const deadChild = spawnSync(process.execPath, ["-e", "process.exit(0)"])
  assert.ok(deadChild.pid && !isPidAlive(deadChild.pid))

  mkdirSync(dirname(fix.lockPath), { recursive: true })
  writeFileSync(fix.lockPath, `${deadChild.pid}\n`, "utf8")

  // Dead lock owner is reclaimed cleanly.
  const daemon = await startHookDaemon({
    socketPath: fix.socketPath,
    modulePath: DIST_INDEX_PATH,
    adapterFactory: "createClaudeCodeAdapter",
    env: fix.env,
    idleTimeoutMs: 5000,
  })
  try {
    assert.equal(existsSync(fix.socketPath), true)
    assert.equal(existsSync(fix.lockPath), true)

    // Second concurrent startHookDaemon targeting the same socket refuses without breaking the live daemon.
    await assert.rejects(
      () =>
        startHookDaemon({
          socketPath: fix.socketPath,
          modulePath: DIST_INDEX_PATH,
          adapterFactory: "createClaudeCodeAdapter",
          env: fix.env,
          idleTimeoutMs: 5000,
        }),
      (err: NodeJS.ErrnoException) => err.code === "EALREADY",
    )

    const res = await sendHookToDaemon(fix.socketPath, {
      protocol: HOOK_DAEMON_PROTOCOL_VERSION,
      adapterFactory: "createClaudeCodeAdapter",
      moduleUrl: DIST_INDEX_URL,
      payload: { hook_event_name: "UserPromptSubmit", session_id: "s_dup", prompt: "hi", cwd: fix.workspace },
      cwd: fix.workspace,
      clientPid: process.pid,
      clientPpid: process.ppid,
      env: pickForwardedEnv(fix.env),
    })
    assert.equal(res.status, "answered")
    assert.match(res.stdout, /singleton/)
  } finally {
    await daemon.stop()
  }
  assert.equal(existsSync(fix.socketPath), false)
  assert.equal(existsSync(fix.lockPath), false)
})

test("concurrent cold slot invocations converge on one warm daemon without leaking duplicates", async (t) => {
  const fix = makeFixture(`
const marker = process.pid
export const createSampleTool = () => ({
  id: "sample",
  handle(event) {
    if (event.kind === "prompt") return [{ kind: "say", text: "pid=" + marker }]
    return []
  },
})
`)
  let daemonPid = 0
  t.after(async () => {
    if (daemonPid > 0) {
      try { process.kill(daemonPid, "SIGTERM") } catch { /* already gone */ }
      await waitFor(() => !isPidAlive(daemonPid), 2000)
    }
    fix.cleanup()
  })

  installIdePlugin({ env: fix.env, ides: ["claude-code"], modulePath: DIST_INDEX_PATH, registerWithIde: false })
  const script = join(pluginSlotRoot("claude-code", fix.env), "bin", "agentic-ide-hook.mjs")
  const payload = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s_burst", prompt: "hello", cwd: fix.workspace })

  const invoke = () =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [script], { env: fix.env })
      let stdout = ""
      let stderr = ""
      child.stdout.on("data", (d) => { stdout += String(d) })
      child.stderr.on("data", (d) => { stderr += String(d) })
      child.once("close", (status) => resolve({ status, stdout, stderr }))
      child.stdin.end(payload)
    })

  // Fire 6 simultaneous cold hook invocations before any daemon exists.
  const coldResults = await Promise.all(Array.from({ length: 6 }, invoke))
  for (const r of coldResults) {
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /pid=\d+/)
  }

  assert.equal(await waitFor(() => existsSync(fix.socketPath) && existsSync(fix.lockPath), 4000), true)

  // Warm calls must all hit the exact same singleton daemon recorded in the lockfile.
  const warmResults = await Promise.all(Array.from({ length: 4 }, invoke))
  const warmPids = new Set(warmResults.map((r) => /pid=(\d+)/.exec(r.stdout)?.[1]))
  assert.equal(warmPids.size, 1, `expected 1 warm daemon PID, saw ${[...warmPids].join(", ")}`)
  daemonPid = Number([...warmPids][0])
  assert.ok(daemonPid > 0 && isPidAlive(daemonPid))
  const lockOwner = Number(readFileSync(fix.lockPath, "utf8").trim().split(/\s+/)[0])
  assert.equal(lockOwner, daemonPid)
})

test("stale reload hands off singleton lock cleanly to one fresh replacement daemon", async (t) => {
  const fix = makeFixture(`
const marker = process.pid
export const createSampleTool = () => ({
  id: "sample",
  handle(event) {
    if (event.kind === "prompt") return [{ kind: "say", text: "v1-pid=" + marker }]
    return []
  },
})
`)
  const toolModule = join(fix.root, "sample-tool.mjs")
  const knownPids = new Set<number>()
  t.after(async () => {
    for (const pid of knownPids) {
      if (pid > 0) {
        try { process.kill(pid, "SIGTERM") } catch { /* already gone */ }
      }
    }
    await waitFor(() => [...knownPids].every((p) => !isPidAlive(p)), 2000)
    fix.cleanup()
  })

  installIdePlugin({ env: fix.env, ides: ["claude-code"], modulePath: DIST_INDEX_PATH, registerWithIde: false })
  const script = join(pluginSlotRoot("claude-code", fix.env), "bin", "agentic-ide-hook.mjs")
  const payload = JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s_reload", prompt: "hi", cwd: fix.workspace })

  // Cold boot spawns daemon v1.
  const cold = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
  assert.equal(cold.status, 0, cold.stderr)
  assert.equal(await waitFor(() => existsSync(fix.socketPath) && existsSync(fix.lockPath), 4000), true)

  const warmV1 = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
  assert.equal(warmV1.status, 0, warmV1.stderr)
  const v1Pid = Number(/v1-pid=(\d+)/.exec(warmV1.stdout)?.[1])
  assert.ok(v1Pid > 0)
  knownPids.add(v1Pid)

  // Update tool module on disk -> next call triggers stale reload and cleanly spawns daemon v2.
  writeFileSync(
    toolModule,
    `
const marker = process.pid
export const createSampleTool = () => ({
  id: "sample",
  handle(event) {
    if (event.kind === "prompt") return [{ kind: "say", text: "v2-pid=" + marker }]
    return []
  },
})
`,
    "utf8",
  )

  const reloadHit = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
  assert.equal(reloadHit.status, 0, reloadHit.stderr)
  assert.match(reloadHit.stdout, /v2-pid=\d+/)

  assert.equal(
    await waitFor(() => {
      if (!existsSync(fix.socketPath) || !existsSync(fix.lockPath)) return false
      const owner = Number(readFileSync(fix.lockPath, "utf8").trim().split(/\s+/)[0])
      return owner > 0 && owner !== v1Pid
    }, 4000),
    true,
    "replacement daemon v2 should acquire singleton lock promptly after stale reload",
  )

  const warmV2 = spawnSync(process.execPath, [script], { encoding: "utf8", input: payload, env: fix.env })
  assert.equal(warmV2.status, 0, warmV2.stderr)
  const v2Pid = Number(/v2-pid=(\d+)/.exec(warmV2.stdout)?.[1])
  assert.ok(v2Pid > 0 && v2Pid !== v1Pid)
  knownPids.add(v2Pid)
  assert.equal(await waitFor(() => !isPidAlive(v1Pid), 3000), true, "old stale daemon v1 must have exited")
})
