import type { AgenticIde } from "../events.js"
import type { ProcessInfo } from "../resolve-ide-pid.js"

/** Safe non-flag session identifier pattern shared across live local discovery and control. */
export const SAFE_LIVE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/

/** Strict hexadecimal X11 window identifier emitted by `wmctrl -lp`. */
export const WMCTRL_WINDOW_ID_RE = /^0x[0-9a-fA-F]+$/

/** Maximum trimmed message length accepted for live message dispatch. */
export const MAX_LIVE_MESSAGE_CHARS = 8_000

/** Hint supplied by callers (such as rattorney session records) to aid local window/capability matching. */
export interface LocalSessionHint {
  readonly sessionId: string
  readonly ide: AgenticIde
  readonly idePid?: number
  readonly title?: string
  readonly cwd?: string
}

export type LocalLiveSessionMode = "interactive" | "background" | "daemon" | "gui" | "thread"

export type LocalLiveFocusKind = "window" | "attach" | "daemon-attach"

export type LocalLiveMessageKind = "opencode-run" | "codex-queue"

/** Normalized running state and safe non-forking control capabilities for one local IDE session. */
export interface LocalLiveSessionCapability {
  readonly ide: AgenticIde
  readonly sessionId: string
  readonly running: boolean
  readonly mode?: LocalLiveSessionMode
  readonly status?: "busy" | "idle"
  readonly agentId?: string
  readonly pid?: number
  readonly cwd?: string
  readonly name?: string
  readonly canFocus: boolean
  readonly focusKind?: LocalLiveFocusKind
  readonly windowId?: string
  readonly windowTitle?: string
  readonly sharedTerminalWindow?: boolean
  readonly canMessage: boolean
  readonly messageKind?: LocalLiveMessageKind
  readonly unsupportedMessageReason?: string
}

export interface LocalIdeBinaryAvailability {
  readonly binaryAvailable: boolean
  readonly daemonReachable?: boolean
}

/** Read-only snapshot of running local workstation IDE sessions and tool availability. */
export interface LocalLiveSessionsSnapshot {
  readonly inspectedAt: string
  readonly wmctrlAvailable: boolean
  readonly sessions: readonly LocalLiveSessionCapability[]
  readonly bySessionId: Readonly<Record<string, LocalLiveSessionCapability>>
  readonly availability: Readonly<Record<AgenticIde, LocalIdeBinaryAvailability>>
}

export interface LocalLiveExecResult {
  readonly ok: boolean
  readonly exitCode: number | null
  readonly stdout: string
  readonly stderr: string
  readonly error?: string
}

export interface LocalLiveSpawnInput {
  readonly binary: string
  readonly args: readonly string[]
  readonly cwd?: string
  readonly env: NodeJS.ProcessEnv
}

/** Injectable side-effect dependencies for deterministic hermetic tests. */
export interface LocalLiveSessionsDeps {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly now?: () => number
  readonly timeoutMs?: number
  readonly findBinary?: (command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) => string | undefined
  readonly execCommand?: (
    binary: string,
    args: readonly string[],
    options: { readonly cwd?: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number },
  ) => Promise<LocalLiveExecResult>
  readonly spawnDetached?: (input: LocalLiveSpawnInput) => { readonly pid?: number }
  readonly readProcess?: (pid: number) => ProcessInfo | null
}

export interface FocusLocalLiveSessionRequest {
  readonly sessionId: string
  readonly ide?: AgenticIde
  readonly idePid?: number
  readonly title?: string
  readonly cwd?: string
  readonly snapshot?: LocalLiveSessionsSnapshot
}

export type FocusLocalLiveSessionResult =
  | {
      readonly ok: true
      readonly method: "window"
      readonly ide: AgenticIde
      readonly sessionId: string
      readonly windowId: string
      readonly windowTitle?: string
      readonly sharedTerminalWindow?: boolean
      readonly detail: string
    }
  | {
      readonly ok: true
      readonly method: "terminal-attach"
      readonly ide: AgenticIde
      readonly sessionId: string
      readonly binary: string
      readonly args: readonly string[]
      readonly cwd?: string
      readonly label: string
      readonly detail: string
    }
  | {
      readonly ok: false
      readonly code:
        | "invalid_session_id"
        | "no_live_session"
        | "window_focus_unavailable"
        | "binary_not_found"
        | "focus_failed"
      readonly detail: string
      readonly recovery: string
    }

export interface SendLocalLiveMessageRequest {
  readonly sessionId: string
  readonly ide: AgenticIde
  readonly message: string
  readonly cwd?: string
  readonly idePid?: number
  readonly title?: string
  readonly snapshot?: LocalLiveSessionsSnapshot
}

export type SendLocalLiveMessageResult =
  | {
      readonly ok: true
      readonly method: LocalLiveMessageKind
      readonly ide: AgenticIde
      readonly sessionId: string
      readonly pid?: number
      readonly detail: string
      readonly output?: string
    }
  | {
      readonly ok: false
      readonly code:
        | "invalid_session_id"
        | "invalid_message"
        | "live_messaging_unsupported"
        | "binary_not_found"
        | "send_failed"
      readonly detail: string
      readonly recovery: string
    }
