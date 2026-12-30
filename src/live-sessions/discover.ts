import { execFile, spawn } from "node:child_process"
import { accessSync, constants as fsConstants } from "node:fs"
import { delimiter, join } from "node:path"
import { connectTo } from "@cmoniq/cmoniq-logging"
import type { AgenticIde } from "../events.js"
import { readLinuxProcess } from "../resolve-ide-pid.js"
import {
  SAFE_LIVE_SESSION_ID_RE,
  type LocalLiveExecResult,
  type LocalLiveSessionCapability,
  type LocalLiveSessionsDeps,
  type LocalLiveSessionsSnapshot,
  type LocalLiveSpawnInput,
  type LocalSessionHint,
} from "./types.js"
import { findAncestorWindowForPid, findAntigravityWindow, indexWindowsByPid, parseWmctrlWindows, type WmctrlWindow } from "./windows.js"

const DEFAULT_PROBE_TIMEOUT_MS = 2_500
const MAX_EXEC_BUFFER = 2 * 1024 * 1024

const CLAUDE_INTERACTIVE_UNSUPPORTED =
  "Claude Code interactive TUI has no live IPC and --resume would fork the running session; focus the terminal window and copy your reply, or resume once stopped."
const CLAUDE_BACKGROUND_UNSUPPORTED =
  "Claude Code background agents do not accept non-interactive live message injection; attach the session in a terminal or resume once stopped."
const ANTIGRAVITY_GUI_UNSUPPORTED =
  "Antigravity desktop conversations have no external live message IPC; focus the Antigravity window and copy your reply, or resume a CLI conversation once stopped."

interface ParsedClaudeAgent {
  readonly sessionId: string
  readonly kind: "interactive" | "background"
  readonly pid?: number
  readonly agentId?: string
  readonly cwd?: string
  readonly name?: string
  readonly status?: "busy" | "idle"
}

interface ParsedOpenCodeSession {
  readonly id: string
  readonly title?: string
  readonly directory?: string
}

/** Locate an executable on PATH without spawning a shell. */
export function defaultFindBinary(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (!command || command.includes("/") || command.includes("\\")) return undefined
  const pathEnv = env.PATH ?? ""
  const dirs = pathEnv.split(delimiter).filter(Boolean)
  const exts = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean) : [""]
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, ext && !command.toLowerCase().endsWith(ext.toLowerCase()) ? `${command}${ext}` : command)
      try {
        accessSync(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK)
        return candidate
      } catch {
        // Keep scanning PATH entries.
      }
    }
  }
  return undefined
}

/** Execute an argv-only command with a bounded timeout and zero shell interpolation. */
export function defaultExecCommand(
  binary: string,
  args: readonly string[],
  options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
): Promise<LocalLiveExecResult> {
  return new Promise((resolve) => {
    // connection: callers
    execFile(
      binary,
      [...args],
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: MAX_EXEC_BUFFER,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, exitCode: 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
          return
        }
        const code = typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : null
        resolve({
          ok: false,
          exitCode: code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          error: err.message,
        })
      },
    )
  })
}

/** Spawn a detached argv-only background child process with stdio unattached. */
export function defaultSpawnDetached(input: LocalLiveSpawnInput): { readonly pid?: number } {
  // connection: callers
  const child = spawn(input.binary, [...input.args], {
    cwd: input.cwd,
    env: input.env,
    detached: true,
    stdio: "ignore",
    shell: false,
    windowsHide: true,
  })
  child.unref()
  return child.pid !== undefined ? { pid: child.pid } : {}
}

/** Parse `claude agents --json` output into validated live agent records. */
export function parseClaudeAgentsJson(stdout: string): ParsedClaudeAgent[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const agents: ParsedClaudeAgent[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const sessionId = typeof rec.sessionId === "string" ? rec.sessionId.trim() : ""
    if (!sessionId || !SAFE_LIVE_SESSION_ID_RE.test(sessionId)) continue
    const kind = rec.kind === "background" ? "background" : rec.kind === "interactive" ? "interactive" : undefined
    if (!kind) continue
    const pid = typeof rec.pid === "number" && Number.isInteger(rec.pid) && rec.pid > 0 ? rec.pid : undefined
    const agentId = typeof rec.id === "string" && SAFE_LIVE_SESSION_ID_RE.test(rec.id.trim()) ? rec.id.trim() : undefined
    const cwd = typeof rec.cwd === "string" && rec.cwd.trim() ? rec.cwd.trim() : undefined
    const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : undefined
    const status = rec.status === "busy" ? "busy" : rec.status === "idle" ? "idle" : undefined
    agents.push({
      sessionId,
      kind,
      ...(pid !== undefined ? { pid } : {}),
      ...(agentId ? { agentId } : {}),
      ...(cwd ? { cwd } : {}),
      ...(name ? { name } : {}),
      ...(status ? { status } : {}),
    })
  }
  return agents
}

/** Parse `opencode session list --format json` output into session descriptors. */
export function parseOpenCodeSessionsJson(stdout: string): ParsedOpenCodeSession[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: ParsedOpenCodeSession[] = []
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === "string" ? rec.id.trim() : ""
    if (!id || !SAFE_LIVE_SESSION_ID_RE.test(id)) continue
    const title = typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : undefined
    const directory = typeof rec.directory === "string" && rec.directory.trim() ? rec.directory.trim() : undefined
    out.push({ id, ...(title ? { title } : {}), ...(directory ? { directory } : {}) })
  }
  return out
}

/**
 * Inspect running local workstation sessions across installed agentic IDEs (`SRQ-AIA-026`).
 * Strictly read-only, bounded-timeout, argv-only, and degrades cleanly when binaries or X11 are absent.
 */
export async function inspectLocalLiveSessions(options: {
  readonly hints?: readonly LocalSessionHint[]
  readonly deps?: LocalLiveSessionsDeps
} = {}): Promise<LocalLiveSessionsSnapshot> {
  const deps = options.deps ?? {}
  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const nowMs = (deps.now ?? Date.now)()
  const timeoutMs = deps.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const findBinary = deps.findBinary ?? defaultFindBinary
  const execCommand = deps.execCommand ?? defaultExecCommand
  const readProcess = deps.readProcess ?? readLinuxProcess
  const hints = options.hints ?? []

  const wmctrlBinary = platform === "linux" && env.DISPLAY ? findBinary("wmctrl", env, platform) : undefined
  const claudeBinary = findBinary("claude", env, platform)
  const opencodeBinary = findBinary("opencode", env, platform)
  const codexBinary = findBinary("codex", env, platform)
  const agyBinary = findBinary("agy", env, platform)

  if (claudeBinary || opencodeBinary) connectTo("agents", "cli")
  const [wmctrlRes, claudeRes, opencodeRes] = await Promise.all([
    wmctrlBinary ? execCommand(wmctrlBinary, ["-lp"], { env, timeoutMs }) : Promise.resolve(undefined),
    claudeBinary ? execCommand(claudeBinary, ["agents", "--json"], { env, timeoutMs }) : Promise.resolve(undefined),
    opencodeBinary
      ? execCommand(opencodeBinary, ["session", "list", "--format", "json"], { env, timeoutMs })
      : Promise.resolve(undefined),
  ])

  const windows: readonly WmctrlWindow[] = wmctrlRes?.ok ? parseWmctrlWindows(wmctrlRes.stdout) : []
  const windowsByPid = indexWindowsByPid(windows)
  const wmctrlAvailable = Boolean(wmctrlBinary && wmctrlRes?.ok)
  const claudeAgents = claudeRes?.ok ? parseClaudeAgentsJson(claudeRes.stdout) : []
  const opencodeDaemonReachable = Boolean(opencodeBinary && opencodeRes?.ok)
  const opencodeSessions = opencodeDaemonReachable && opencodeRes ? parseOpenCodeSessionsJson(opencodeRes.stdout) : []

  const bySession = new Map<string, LocalLiveSessionCapability>()

  // 1. Claude Code interactive & background agents
  const claudeMatchedWindows = new Map<string, WmctrlWindow>()
  const claudeWindowUseCount = new Map<string, number>()
  for (const agent of claudeAgents) {
    if (agent.kind === "interactive" && agent.pid !== undefined) {
      const win = findAncestorWindowForPid(agent.pid, windowsByPid, readProcess, agent.name)
      if (win) {
        claudeMatchedWindows.set(agent.sessionId, win)
        claudeWindowUseCount.set(win.id, (claudeWindowUseCount.get(win.id) ?? 0) + 1)
      }
    }
  }
  for (const agent of claudeAgents) {
    if (agent.kind === "background") {
      bySession.set(agent.sessionId, {
        ide: "claude-code",
        sessionId: agent.sessionId,
        running: true,
        mode: "background",
        ...(agent.status ? { status: agent.status } : {}),
        ...(agent.agentId ? { agentId: agent.agentId } : {}),
        ...(agent.pid !== undefined ? { pid: agent.pid } : {}),
        ...(agent.cwd ? { cwd: agent.cwd } : {}),
        ...(agent.name ? { name: agent.name } : {}),
        canFocus: Boolean(claudeBinary && agent.agentId),
        ...(claudeBinary && agent.agentId ? { focusKind: "attach" as const } : {}),
        canMessage: false,
        unsupportedMessageReason: CLAUDE_BACKGROUND_UNSUPPORTED,
      })
      continue
    }
    const win = claudeMatchedWindows.get(agent.sessionId)
    const sharedTerminalWindow = win ? (claudeWindowUseCount.get(win.id) ?? 0) > 1 : false
    bySession.set(agent.sessionId, {
      ide: "claude-code",
      sessionId: agent.sessionId,
      running: true,
      mode: "interactive",
      ...(agent.status ? { status: agent.status } : {}),
      ...(agent.pid !== undefined ? { pid: agent.pid } : {}),
      ...(agent.cwd ? { cwd: agent.cwd } : {}),
      ...(agent.name ? { name: agent.name } : {}),
      canFocus: Boolean(win && wmctrlAvailable),
      ...(win && wmctrlAvailable ? { focusKind: "window" as const, windowId: win.id, windowTitle: win.title } : {}),
      ...(sharedTerminalWindow ? { sharedTerminalWindow: true } : {}),
      canMessage: false,
      unsupportedMessageReason: CLAUDE_INTERACTIVE_UNSUPPORTED,
    })
  }

  // 2. OpenCode daemon sessions (live multi-client daemon, never --standalone)
  for (const ses of opencodeSessions) {
    bySession.set(ses.id, {
      ide: "opencode",
      sessionId: ses.id,
      running: true,
      mode: "daemon",
      ...(ses.directory ? { cwd: ses.directory } : {}),
      ...(ses.title ? { name: ses.title } : {}),
      canFocus: Boolean(opencodeBinary),
      ...(opencodeBinary ? { focusKind: "daemon-attach" as const } : {}),
      canMessage: Boolean(opencodeBinary),
      ...(opencodeBinary ? { messageKind: "opencode-run" as const } : {}),
    })
  }

  // 3. Caller hints (enriches Antigravity windows, Codex queue capability, and unindexed OpenCode sessions)
  for (const hint of hints) {
    if (!SAFE_LIVE_SESSION_ID_RE.test(hint.sessionId) || bySession.has(hint.sessionId)) continue
    if (hint.ide === "antigravity") {
      const win = wmctrlAvailable
        ? findAntigravityWindow(windows, windowsByPid, readProcess, {
            ...(hint.idePid !== undefined ? { idePid: hint.idePid } : {}),
            ...(hint.title ? { title: hint.title } : {}),
          })
        : undefined
      bySession.set(hint.sessionId, {
        ide: "antigravity",
        sessionId: hint.sessionId,
        running: Boolean(win),
        mode: "gui",
        ...(hint.cwd ? { cwd: hint.cwd } : {}),
        ...(hint.title ? { name: hint.title } : {}),
        canFocus: Boolean(win),
        ...(win ? { focusKind: "window" as const, windowId: win.id, windowTitle: win.title } : {}),
        canMessage: false,
        unsupportedMessageReason: ANTIGRAVITY_GUI_UNSUPPORTED,
      })
    } else if (hint.ide === "codex") {
      const win =
        wmctrlAvailable && hint.idePid !== undefined
          ? findAncestorWindowForPid(hint.idePid, windowsByPid, readProcess, hint.title)
          : undefined
      bySession.set(hint.sessionId, {
        ide: "codex",
        sessionId: hint.sessionId,
        running: Boolean(win),
        mode: "thread",
        ...(hint.cwd ? { cwd: hint.cwd } : {}),
        ...(hint.title ? { name: hint.title } : {}),
        canFocus: Boolean(win),
        ...(win ? { focusKind: "window" as const, windowId: win.id, windowTitle: win.title } : {}),
        canMessage: Boolean(codexBinary),
        ...(codexBinary ? { messageKind: "codex-queue" as const } : {}),
      })
    } else if (hint.ide === "opencode" && opencodeBinary) {
      bySession.set(hint.sessionId, {
        ide: "opencode",
        sessionId: hint.sessionId,
        running: false,
        mode: "daemon",
        ...(hint.cwd ? { cwd: hint.cwd } : {}),
        ...(hint.title ? { name: hint.title } : {}),
        canFocus: true,
        focusKind: "daemon-attach",
        canMessage: true,
        messageKind: "opencode-run",
      })
    }
  }

  const sessions = [...bySession.values()]
  const bySessionId: Record<string, LocalLiveSessionCapability> = {}
  for (const item of sessions) bySessionId[item.sessionId] = item

  const availability: Record<AgenticIde, { readonly binaryAvailable: boolean; readonly daemonReachable?: boolean }> = {
    opencode: { binaryAvailable: Boolean(opencodeBinary), daemonReachable: opencodeDaemonReachable },
    "claude-code": { binaryAvailable: Boolean(claudeBinary) },
    codex: { binaryAvailable: Boolean(codexBinary) },
    antigravity: { binaryAvailable: Boolean(agyBinary) || wmctrlAvailable },
  }

  return {
    inspectedAt: new Date(nowMs).toISOString(),
    wmctrlAvailable,
    sessions,
    bySessionId,
    availability,
  }
}
