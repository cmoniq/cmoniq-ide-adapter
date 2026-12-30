import { connectTo } from "@cmoniq/cmoniq-logging"
import { defaultExecCommand, defaultFindBinary, defaultSpawnDetached, inspectLocalLiveSessions } from "./discover.js"
import {
  MAX_LIVE_MESSAGE_CHARS,
  SAFE_LIVE_SESSION_ID_RE,
  WMCTRL_WINDOW_ID_RE,
  type FocusLocalLiveSessionRequest,
  type FocusLocalLiveSessionResult,
  type LocalLiveSessionsDeps,
  type SendLocalLiveMessageRequest,
  type SendLocalLiveMessageResult,
} from "./types.js"

const DEFAULT_CONTROL_TIMEOUT_MS = 8_000

/** Validate a non-flag local live session identifier. */
export function isSafeLiveSessionId(sessionId: string): boolean {
  return SAFE_LIVE_SESSION_ID_RE.test(sessionId)
}

/** Validate a trimmed, non-empty live message without NUL bytes. */
export function validateLiveMessageText(message: string): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly detail: string } {
  if (typeof message !== "string") {
    return { ok: false, detail: "Message must be a string." }
  }
  if (message.includes("\0")) {
    return { ok: false, detail: "Message cannot contain NUL bytes." }
  }
  const trimmed = message.trim()
  if (!trimmed) {
    return { ok: false, detail: "Message cannot be empty." }
  }
  if (trimmed.length > MAX_LIVE_MESSAGE_CHARS) {
    return { ok: false, detail: `Message exceeds ${MAX_LIVE_MESSAGE_CHARS} characters.` }
  }
  return { ok: true, text: trimmed }
}

/**
 * Focus an already-open local desktop/terminal window via `wmctrl -i -a`, or return an
 * argv-only non-forking terminal attach specification (`claude attach` / `opencode --session`).
 */
export async function focusLocalLiveSession(
  request: FocusLocalLiveSessionRequest,
  deps: LocalLiveSessionsDeps = {},
): Promise<FocusLocalLiveSessionResult> {
  const sessionId = request.sessionId.trim()
  if (!isSafeLiveSessionId(sessionId)) {
    return {
      ok: false,
      code: "invalid_session_id",
      detail: `Refused unsafe session identifier "${request.sessionId}".`,
      recovery: "Provide a valid non-flag session identifier.",
    }
  }

  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
  const findBinary = deps.findBinary ?? defaultFindBinary
  // connection: outside — wmctrl
  const execCommand = deps.execCommand ?? defaultExecCommand

  const snapshot =
    request.snapshot ??
    (await inspectLocalLiveSessions({
      hints: request.ide
        ? [
            {
              sessionId,
              ide: request.ide,
              ...(request.idePid !== undefined ? { idePid: request.idePid } : {}),
              ...(request.title ? { title: request.title } : {}),
              ...(request.cwd ? { cwd: request.cwd } : {}),
            },
          ]
        : [],
      deps,
    }))

  const cap = snapshot.bySessionId[sessionId]
  const ide = cap?.ide ?? request.ide
  if (!cap || !ide) {
    return {
      ok: false,
      code: "no_live_session",
      detail: `No live local session was found for "${sessionId}".`,
      recovery: "Use Resume in IDE once the session is stopped, or verify the session is running on this workstation.",
    }
  }

  if (cap.focusKind === "window") {
    const windowId = cap.windowId
    if (!windowId || !WMCTRL_WINDOW_ID_RE.test(windowId)) {
      return {
        ok: false,
        code: "window_focus_unavailable",
        detail: `No verified X11 window identifier is available for session "${sessionId}".`,
        recovery: "Switch to the IDE window manually or install wmctrl on an X11 session.",
      }
    }
    const wmctrlBinary = findBinary("wmctrl", env, platform)
    if (!wmctrlBinary) {
      return {
        ok: false,
        code: "window_focus_unavailable",
        detail: "The `wmctrl` command is not installed or unavailable on PATH.",
        recovery: "Install wmctrl or raise the IDE window manually.",
      }
    }
    const res = await execCommand(wmctrlBinary, ["-i", "-a", windowId], { env, timeoutMs })
    if (!res.ok) {
      return {
        ok: false,
        code: "focus_failed",
        detail: `Failed to focus window ${windowId}: ${res.stderr.trim() || res.error || "wmctrl exited non-zero"}.`,
        recovery: "Switch to the IDE window manually.",
      }
    }
    const tabNote = cap.sharedTerminalWindow
      ? " (Note: multiple Claude sessions share this terminal window; switch to the matching tab if needed.)"
      : ""
    return {
      ok: true,
      method: "window",
      ide,
      sessionId,
      windowId,
      ...(cap.windowTitle ? { windowTitle: cap.windowTitle } : {}),
      ...(cap.sharedTerminalWindow ? { sharedTerminalWindow: true } : {}),
      detail: `Focused window${cap.windowTitle ? ` "${cap.windowTitle}"` : ""}${tabNote}`,
    }
  }

  if (cap.focusKind === "attach" && ide === "claude-code" && cap.agentId) {
    const claudeBinary = findBinary("claude", env, platform)
    if (!claudeBinary) {
      return {
        ok: false,
        code: "binary_not_found",
        detail: "Could not locate `claude` on PATH to attach the background session.",
        recovery: "Ensure Claude Code CLI is on PATH and run `claude attach <id>` manually.",
      }
    }
    return {
      ok: true,
      method: "terminal-attach",
      ide: "claude-code",
      sessionId,
      binary: claudeBinary,
      args: ["attach", cap.agentId],
      ...(cap.cwd ?? request.cwd ? { cwd: cap.cwd ?? request.cwd } : {}),
      label: "Claude Code",
      detail: `Attach live Claude Code background session ${cap.agentId} in a local terminal.`,
    }
  }

  if (cap.focusKind === "daemon-attach" && ide === "opencode") {
    const opencodeBinary = findBinary("opencode", env, platform)
    if (!opencodeBinary) {
      return {
        ok: false,
        code: "binary_not_found",
        detail: "Could not locate `opencode` on PATH to attach the OpenCode session.",
        recovery: "Ensure OpenCode CLI is on PATH.",
      }
    }
    const cwd = cap.cwd ?? request.cwd
    return {
      ok: true,
      method: "terminal-attach",
      ide: "opencode",
      sessionId,
      binary: opencodeBinary,
      args: cwd ? ["--session", sessionId, cwd] : ["--session", sessionId],
      ...(cwd ? { cwd } : {}),
      label: "OpenCode",
      detail: `Attach OpenCode session ${sessionId} to the running background daemon.`,
    }
  }

  return {
    ok: false,
    code: cap.running ? "window_focus_unavailable" : "no_live_session",
    detail: cap.running
      ? `Session "${sessionId}" is running in ${ide}, but no focusable window was matched (wmctrl/X11 unavailable or window not found).`
      : `Session "${sessionId}" is not currently open in a focusable local window.`,
    recovery: cap.running
      ? "Raise the terminal or IDE window manually, or install wmctrl under X11."
      : "Use Resume in IDE to reopen the stopped session.",
  }
}

/**
 * Send a live message into an existing local session strictly via argv-only native commands
 * (`opencode run --session` or `codex queue --thread`), refusing unsupported live foreground
 * TUI / GUI sessions (`claude-code`, `antigravity`) instead of silently forking.
 */
export async function sendLocalLiveMessage(
  request: SendLocalLiveMessageRequest,
  deps: LocalLiveSessionsDeps = {},
): Promise<SendLocalLiveMessageResult> {
  const sessionId = request.sessionId.trim()
  if (!isSafeLiveSessionId(sessionId)) {
    return {
      ok: false,
      code: "invalid_session_id",
      detail: `Refused unsafe session identifier "${request.sessionId}".`,
      recovery: "Provide a valid non-flag session identifier.",
    }
  }

  const msgCheck = validateLiveMessageText(request.message)
  if (!msgCheck.ok) {
    return {
      ok: false,
      code: "invalid_message",
      detail: msgCheck.detail,
      recovery: "Enter a non-empty reply without NUL bytes.",
    }
  }

  const env = deps.env ?? process.env
  const platform = deps.platform ?? process.platform
  const timeoutMs = deps.timeoutMs ?? DEFAULT_CONTROL_TIMEOUT_MS
  const findBinary = deps.findBinary ?? defaultFindBinary
  const execCommand = deps.execCommand ?? defaultExecCommand
  const spawnDetached = deps.spawnDetached ?? defaultSpawnDetached

  if (request.ide === "claude-code") {
    return {
      ok: false,
      code: "live_messaging_unsupported",
      detail:
        "Claude Code does not support live message injection into an active TUI or background session, and `--resume` on a running session forks instead of injecting.",
      recovery: "Use Focus window (or Attach session for background agents) + Copy reply, or use Resume once the session has stopped.",
    }
  }

  if (request.ide === "antigravity") {
    return {
      ok: false,
      code: "live_messaging_unsupported",
      detail: "Antigravity desktop conversations have no external live message IPC.",
      recovery: "Use Focus window + Copy reply to answer inside Antigravity, or resume a stopped CLI conversation.",
    }
  }

  if (request.ide === "opencode") {
    const opencodeBinary = findBinary("opencode", env, platform)
    if (!opencodeBinary) {
      return {
        ok: false,
        code: "binary_not_found",
        detail: "Could not locate `opencode` on PATH.",
        recovery: "Install OpenCode CLI or ensure `opencode` is on PATH.",
      }
    }
    try {
      connectTo("agents", "cli")
      const spawned = spawnDetached({
        binary: opencodeBinary,
        args: ["run", "--session", sessionId, msgCheck.text],
        ...(request.cwd ? { cwd: request.cwd } : {}),
        env,
      })
      return {
        ok: true,
        method: "opencode-run",
        ide: "opencode",
        sessionId,
        ...(spawned.pid !== undefined ? { pid: spawned.pid } : {}),
        detail: `Dispatched live message to OpenCode session ${sessionId} via background daemon.`,
      }
    } catch (err) {
      return {
        ok: false,
        code: "send_failed",
        detail: `Failed to spawn opencode run: ${err instanceof Error ? err.message : String(err)}`,
        recovery: "Verify the OpenCode background service is running (`opencode service status`).",
      }
    }
  }

  // Codex native queue
  const codexBinary = findBinary("codex", env, platform)
  if (!codexBinary) {
    return {
      ok: false,
      code: "binary_not_found",
      detail: "Could not locate `codex` on PATH.",
      recovery: "Install Codex CLI or ensure `codex` is on PATH.",
    }
  }
  connectTo("agents", "cli")
  const res = await execCommand(
    codexBinary,
    ["queue", "--thread", sessionId, "--message", msgCheck.text, "--resume"],
    { ...(request.cwd ? { cwd: request.cwd } : {}), env, timeoutMs },
  )
  if (!res.ok) {
    return {
      ok: false,
      code: "send_failed",
      detail: `codex queue failed: ${res.stderr.trim() || res.stdout.trim() || res.error || "non-zero exit"}.`,
      recovery: "Verify the Codex thread UUID exists or open the session with `codex resume`.",
    }
  }
  return {
    ok: true,
    method: "codex-queue",
    ide: "codex",
    sessionId,
    detail: `Queued live message on Codex thread ${sessionId}.`,
    ...(res.stdout.trim() ? { output: res.stdout.trim() } : {}),
  }
}
