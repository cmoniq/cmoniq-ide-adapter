import { describe, it } from "node:test"
import assert from "node:assert/strict"
import {
  focusLocalLiveSession,
  inspectLocalLiveSessions,
  parseWmctrlWindows,
  sendLocalLiveMessage,
  type LocalLiveExecResult,
  type LocalLiveSessionsDeps,
  type LocalLiveSpawnInput,
  type ProcessInfo,
} from "../src/index.js"

function makeProcTable(rows: readonly ProcessInfo[]): (pid: number) => ProcessInfo | null {
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  return (pid) => byPid.get(pid) ?? null
}

const SAMPLE_WMCTRL = [
  "0x02400004  0 781346 devbox ✳ Rattorney UI",
  "0x03600004  0 4158580 devbox Rattorney UI Improvement ...",
  "0x06600006  0 3088493 devbox user@host: ~",
  "bad-id      0 999999 devbox Should Be Ignored",
].join("\n")

const SAMPLE_CLAUDE_AGENTS = JSON.stringify([
  {
    pid: 2522137,
    id: "2628ba4e",
    cwd: "/tmp/workspace",
    kind: "background",
    sessionId: "2628ba4e-8dd9-42aa-acc2-1020985c121e",
    name: "Background audit",
    status: "idle",
  },
  {
    pid: 3895371,
    cwd: "/tmp/workspace",
    kind: "interactive",
    sessionId: "864febfc-a9d4-4b71-9308-806139c71fce",
    name: "Task A",
    status: "busy",
  },
  {
    pid: 4144969,
    cwd: "/tmp/workspace",
    kind: "interactive",
    sessionId: "2f16d0f5-50dc-494b-aa17-5a91c5958ca0",
    name: "Task B",
    status: "idle",
  },
])

const SAMPLE_OPENCODE_SESSIONS = JSON.stringify([
  {
    id: "ses_live_opencode_1",
    title: "Refactor widget",
    directory: "/tmp/workspace",
    updated: 1798625000000,
  },
])

describe("ide-adapter local live session discovery and control (SRQ-AIA-026)", () => {
  it("parses valid wmctrl -lp rows and ignores malformed window IDs", () => {
    const windows = parseWmctrlWindows(SAMPLE_WMCTRL)
    assert.equal(windows.length, 3)
    assert.deepEqual(windows[0], {
      id: "0x02400004",
      desktop: "0",
      pid: 781346,
      host: "devbox",
      title: "✳ Rattorney UI",
    })
    assert.equal(windows[1]?.pid, 4158580)
    assert.equal(windows[1]?.title, "Rattorney UI Improvement ...")
  })

  it("discovers Claude interactive/background agents, shared Ghostty tabs, OpenCode daemon sessions, Codex queue, and Antigravity windows", async () => {
    const execCalls: Array<{ binary: string; args: readonly string[] }> = []
    const procs = makeProcTable([
      // Two Claude interactive sessions inside the same Ghostty window (pid 781346)
      { pid: 3895371, ppid: 3895100, comm: "claude" },
      { pid: 3895100, ppid: 781346, comm: "bash" },
      { pid: 4144969, ppid: 4144900, comm: "claude" },
      { pid: 4144900, ppid: 781346, comm: "bash" },
      { pid: 781346, ppid: 1, comm: "ghostty" },
      // Antigravity language_server child under antigravity-app (pid 4158580)
      { pid: 4158707, ppid: 4158580, comm: "language_server" },
      { pid: 4158580, ppid: 1, comm: "antigravity-app" },
    ])

    const deps: LocalLiveSessionsDeps = {
      platform: "linux",
      env: { DISPLAY: ":0", PATH: "/usr/bin" },
      now: () => Date.parse("2026-12-30T12:00:00.000Z"),
      readProcess: procs,
      findBinary: (cmd) => `/usr/bin/${cmd}`,
      execCommand: async (binary, args): Promise<LocalLiveExecResult> => {
        execCalls.push({ binary, args })
        if (binary.endsWith("/wmctrl")) return { ok: true, exitCode: 0, stdout: SAMPLE_WMCTRL, stderr: "" }
        if (binary.endsWith("/claude")) return { ok: true, exitCode: 0, stdout: SAMPLE_CLAUDE_AGENTS, stderr: "" }
        if (binary.endsWith("/opencode")) return { ok: true, exitCode: 0, stdout: SAMPLE_OPENCODE_SESSIONS, stderr: "" }
        return { ok: false, exitCode: 1, stdout: "", stderr: "unexpected" }
      },
    }

    const snap = await inspectLocalLiveSessions({
      hints: [
        { sessionId: "agy-ses-1", ide: "antigravity", idePid: 4158707, title: "Rattorney UI Improvement" },
        { sessionId: "codex-thread-1", ide: "codex", cwd: "/tmp/workspace" },
      ],
      deps,
    })

    // Never pass --standalone to opencode
    const ocCall = execCalls.find((c) => c.binary.endsWith("/opencode"))
    assert.ok(ocCall)
    assert.deepEqual(ocCall.args, ["session", "list", "--format", "json"])
    assert.equal(snap.wmctrlAvailable, true)
    assert.equal(snap.availability.opencode.daemonReachable, true)
    assert.equal(snap.availability.codex.binaryAvailable, true)

    // Claude background -> attach
    const bg = snap.bySessionId["2628ba4e-8dd9-42aa-acc2-1020985c121e"]
    assert.ok(bg)
    assert.equal(bg.running, true)
    assert.equal(bg.mode, "background")
    assert.equal(bg.canFocus, true)
    assert.equal(bg.focusKind, "attach")
    assert.equal(bg.agentId, "2628ba4e")
    assert.equal(bg.canMessage, false)

    // Claude interactive (two tabs sharing pid 781346) -> window + sharedTerminalWindow
    const fgA = snap.bySessionId["864febfc-a9d4-4b71-9308-806139c71fce"]
    const fgB = snap.bySessionId["2f16d0f5-50dc-494b-aa17-5a91c5958ca0"]
    assert.ok(fgA && fgB)
    assert.equal(fgA.mode, "interactive")
    assert.equal(fgA.status, "busy")
    assert.equal(fgA.canFocus, true)
    assert.equal(fgA.focusKind, "window")
    assert.equal(fgA.windowId, "0x02400004")
    assert.equal(fgA.sharedTerminalWindow, true)
    assert.equal(fgA.canMessage, false)
    assert.equal(fgB.sharedTerminalWindow, true)

    // OpenCode daemon -> daemon-attach + opencode-run
    const oc = snap.bySessionId["ses_live_opencode_1"]
    assert.ok(oc)
    assert.equal(oc.running, true)
    assert.equal(oc.canFocus, true)
    assert.equal(oc.focusKind, "daemon-attach")
    assert.equal(oc.canMessage, true)
    assert.equal(oc.messageKind, "opencode-run")

    // Antigravity -> matched via idePid ancestry to window 0x03600004
    const agy = snap.bySessionId["agy-ses-1"]
    assert.ok(agy)
    assert.equal(agy.running, true)
    assert.equal(agy.canFocus, true)
    assert.equal(agy.focusKind, "window")
    assert.equal(agy.windowId, "0x03600004")
    assert.equal(agy.canMessage, false)

    // Codex -> codex-queue enabled
    const codex = snap.bySessionId["codex-thread-1"]
    assert.ok(codex)
    assert.equal(codex.canMessage, true)
    assert.equal(codex.messageKind, "codex-queue")
  })

  it("degrades cleanly when binaries, X11 DISPLAY, or commands are unavailable", async () => {
    const snap = await inspectLocalLiveSessions({
      hints: [
        { sessionId: "agy-offline", ide: "antigravity", idePid: 12345 },
        { sessionId: "codex-offline", ide: "codex" },
      ],
      deps: {
        platform: "linux",
        env: { PATH: "" },
        findBinary: () => undefined,
        execCommand: async () => {
          throw new Error("should not execute missing binaries")
        },
      },
    })
    assert.equal(snap.wmctrlAvailable, false)
    assert.equal(snap.availability.opencode.binaryAvailable, false)
    assert.equal(snap.availability["claude-code"].binaryAvailable, false)
    assert.equal(snap.availability.codex.binaryAvailable, false)
    assert.equal(snap.bySessionId["agy-offline"]?.canFocus, false)
    assert.equal(snap.bySessionId["codex-offline"]?.canMessage, false)
  })

  it("focuses live X11 windows via wmctrl -i -a and returns non-forking terminal-attach specs for Claude background and OpenCode", async () => {
    const wmctrlCalls: Array<readonly string[]> = []
    const deps: LocalLiveSessionsDeps = {
      platform: "linux",
      env: { DISPLAY: ":0", PATH: "/usr/bin" },
      findBinary: (cmd) => `/usr/bin/${cmd}`,
      readProcess: makeProcTable([
        { pid: 3895371, ppid: 781346, comm: "claude" },
        { pid: 781346, ppid: 1, comm: "ghostty" },
      ]),
      execCommand: async (binary, args) => {
        if (binary.endsWith("/wmctrl") && args[0] === "-lp") return { ok: true, exitCode: 0, stdout: SAMPLE_WMCTRL, stderr: "" }
        if (binary.endsWith("/wmctrl") && args[0] === "-i") {
          wmctrlCalls.push(args)
          return { ok: true, exitCode: 0, stdout: "", stderr: "" }
        }
        if (binary.endsWith("/claude")) return { ok: true, exitCode: 0, stdout: SAMPLE_CLAUDE_AGENTS, stderr: "" }
        if (binary.endsWith("/opencode")) return { ok: true, exitCode: 0, stdout: SAMPLE_OPENCODE_SESSIONS, stderr: "" }
        return { ok: false, exitCode: 1, stdout: "", stderr: "fail" }
      },
    }

    // 1. Claude interactive -> wmctrl -i -a 0x02400004
    const winRes = await focusLocalLiveSession({ sessionId: "864febfc-a9d4-4b71-9308-806139c71fce", ide: "claude-code" }, deps)
    assert.equal(winRes.ok, true)
    if (winRes.ok && winRes.method === "window") {
      assert.equal(winRes.windowId, "0x02400004")
    } else {
      assert.fail("expected window focus")
    }
    assert.deepEqual(wmctrlCalls, [["-i", "-a", "0x02400004"]])

    // 2. Claude background -> claude attach 2628ba4e
    const bgRes = await focusLocalLiveSession({ sessionId: "2628ba4e-8dd9-42aa-acc2-1020985c121e", ide: "claude-code" }, deps)
    assert.equal(bgRes.ok, true)
    if (bgRes.ok && bgRes.method === "terminal-attach") {
      assert.equal(bgRes.binary, "/usr/bin/claude")
      assert.deepEqual(bgRes.args, ["attach", "2628ba4e"])
    } else {
      assert.fail("expected terminal-attach for Claude background")
    }

    // 3. OpenCode -> opencode --session ses_live_opencode_1 /tmp/workspace (never --standalone)
    const ocRes = await focusLocalLiveSession({ sessionId: "ses_live_opencode_1", ide: "opencode" }, deps)
    assert.equal(ocRes.ok, true)
    if (ocRes.ok && ocRes.method === "terminal-attach") {
      assert.equal(ocRes.binary, "/usr/bin/opencode")
      assert.deepEqual(ocRes.args, ["--session", "ses_live_opencode_1", "/tmp/workspace"])
      assert.equal(ocRes.args.includes("--standalone"), false)
    } else {
      assert.fail("expected terminal-attach for OpenCode")
    }

    // 4. Rejects unsafe flag-like session ID and unknown sessions
    const badRes = await focusLocalLiveSession({ sessionId: "--evil", ide: "opencode" }, deps)
    assert.equal(badRes.ok, false)
    if (!badRes.ok) assert.equal(badRes.code, "invalid_session_id")

    const missRes = await focusLocalLiveSession({ sessionId: "nonexistent-ses", ide: "claude-code" }, deps)
    assert.equal(missRes.ok, false)
    if (!missRes.ok) assert.equal(missRes.code, "no_live_session")
  })

  it("dispatches argv-only live messages for OpenCode and Codex while refusing foreground Claude and Antigravity without forking", async () => {
    const spawned: LocalLiveSpawnInput[] = []
    const executed: Array<{ binary: string; args: readonly string[] }> = []
    const deps: LocalLiveSessionsDeps = {
      platform: "linux",
      env: { PATH: "/usr/bin" },
      findBinary: (cmd) => `/usr/bin/${cmd}`,
      spawnDetached: (input) => {
        spawned.push(input)
        return { pid: 55512 }
      },
      execCommand: async (binary, args) => {
        executed.push({ binary, args })
        return { ok: true, exitCode: 0, stdout: "queued", stderr: "" }
      },
    }

    // OpenCode live send -> detached opencode run --session <id> <msg>
    const oc = await sendLocalLiveMessage(
      { sessionId: "ses_live_opencode_1", ide: "opencode", message: "  Proceed with Option A  ", cwd: "/tmp/workspace" },
      deps,
    )
    assert.equal(oc.ok, true)
    if (oc.ok) {
      assert.equal(oc.method, "opencode-run")
      assert.equal(oc.pid, 55512)
    }
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0]?.binary, "/usr/bin/opencode")
    assert.deepEqual(spawned[0]?.args, ["run", "--session", "ses_live_opencode_1", "Proceed with Option A"])
    assert.equal(spawned[0]?.args.includes("--standalone"), false)

    // Codex live queue -> codex queue --thread <id> --message <msg> --resume
    const cx = await sendLocalLiveMessage(
      { sessionId: "11111111-2222-3333-4444-555555555555", ide: "codex", message: "Keep existing schema" },
      deps,
    )
    assert.equal(cx.ok, true)
    if (cx.ok) assert.equal(cx.method, "codex-queue")
    assert.deepEqual(executed, [
      {
        binary: "/usr/bin/codex",
        args: ["queue", "--thread", "11111111-2222-3333-4444-555555555555", "--message", "Keep existing schema", "--resume"],
      },
    ])

    // Claude Code & Antigravity -> structured live_messaging_unsupported (zero spawns/execs)
    const cl = await sendLocalLiveMessage({ sessionId: "864febfc-a9d4-4b71-9308-806139c71fce", ide: "claude-code", message: "Hi" }, deps)
    assert.equal(cl.ok, false)
    if (!cl.ok) {
      assert.equal(cl.code, "live_messaging_unsupported")
      assert.match(cl.recovery, /Focus window/i)
    }
    const ag = await sendLocalLiveMessage({ sessionId: "agy-ses-1", ide: "antigravity", message: "Hi" }, deps)
    assert.equal(ag.ok, false)
    if (!ag.ok) {
      assert.equal(ag.code, "live_messaging_unsupported")
      assert.match(ag.recovery, /Focus window/i)
    }
    assert.equal(spawned.length, 1)
    assert.equal(executed.length, 1)

    // Invalid inputs refused before any dispatch
    const nul = await sendLocalLiveMessage({ sessionId: "ses_1", ide: "opencode", message: "bad\0msg" }, deps)
    assert.equal(nul.ok, false)
    if (!nul.ok) assert.equal(nul.code, "invalid_message")

    const empty = await sendLocalLiveMessage({ sessionId: "ses_1", ide: "codex", message: "   " }, deps)
    assert.equal(empty.ok, false)
    if (!empty.ok) assert.equal(empty.code, "invalid_message")

    const tooLong = await sendLocalLiveMessage({ sessionId: "ses_1", ide: "codex", message: "x".repeat(8001) }, deps)
    assert.equal(tooLong.ok, false)
    if (!tooLong.ok) assert.equal(tooLong.code, "invalid_message")

    const badId = await sendLocalLiveMessage({ sessionId: "-flag", ide: "opencode", message: "ok" }, deps)
    assert.equal(badId.ok, false)
    if (!badId.ok) assert.equal(badId.code, "invalid_session_id")
  })
})
