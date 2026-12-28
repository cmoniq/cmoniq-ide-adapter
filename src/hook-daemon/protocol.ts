import { createHash } from "node:crypto"
import { existsSync, realpathSync, statSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { CMONIQ_DISABLED_ENV } from "@cmoniq/cmoniq-config"
import { cmoniqToolsPath } from "../manifest.js"

/** Wire protocol version spoken over the local Unix domain socket. */
export const HOOK_DAEMON_PROTOCOL_VERSION = 1

/** Default idle shutdown timeout (10 minutes) so unused daemons exit cleanly. */
export const DEFAULT_HOOK_DAEMON_IDLE_MS = 10 * 60 * 1000

/** Default client timeout waiting for a warm daemon response before falling back cold. */
export const DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS = 2500

/** Environment variable that explicitly disables warm hook daemon dispatch when set to `off`. */
export const HOOK_DAEMON_ENV = "CMONIQ_HOOK_DAEMON"

/** Environment variable overriding idle auto-shutdown duration in milliseconds (primarily for tests). */
export const HOOK_DAEMON_IDLE_ENV = "CMONIQ_HOOK_DAEMON_IDLE_MS"

/** Maximum Unix domain socket path length kept comfortably below Linux's 108-byte sun_path limit. */
const MAX_UNIX_SOCKET_PATH_BYTES = 96

/** Scoped per-call environment keys forwarded safely from the thin hook client to the warm daemon. */
export const FORWARDED_ENV_KEYS = [
  "CLAUDE_ENV_FILE",
  "CODEX_HOME",
  "TASKYBARA_TASK_ID",
  "RATTORNEY_GUARD_MAIN",
  "RATTORNEY_GUARD_CHECKOUT",
  "RATTORNEY_CONTRACT_PUBLISH",
  "RATTORNEY_SESSION_ID",
  "RATTORNEY_PROGRAM",
  "CMONIQ_IDE",
  "RATTORNEY_STORE_TIMEOUT_MS",
  "RATTORNEY_CONFIG_DIR",
  "RATTORNEY_READ_BUDGET_DIR",
  "RIZZSTRUCTIONS_STATE_DIR",
  "CMONIQ_WORK_FOCUS_STATE_DIR",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "CMONIQ_TOOLS_FILE",
  CMONIQ_DISABLED_ENV,
  "HOME",
  "PATH",
] as const

/** One NDJSON hook request sent from `agentic-ide-hook.mjs` to the warm daemon. */
export interface HookDaemonRequest {
  readonly protocol: typeof HOOK_DAEMON_PROTOCOL_VERSION
  readonly adapterFactory: string
  readonly moduleUrl: string
  readonly payload: unknown
  readonly cwd: string
  readonly clientPid: number
  readonly clientPpid: number
  readonly env: Readonly<Record<string, string | undefined>>
}

/** One NDJSON hook response returned by the warm daemon. */
export interface HookDaemonResponse {
  readonly ok: boolean
  readonly stale?: boolean
  readonly stdout?: string
  readonly error?: string
}

/** Parameters identifying one warm hook daemon socket. */
export interface HookDaemonIdentity {
  readonly stateDir: string
  readonly toolsScope: string
  readonly adapterFactory: string
  readonly moduleUrl: string
}

/** Resolve the state directory used to place hook daemon sockets. */
export function hookDaemonStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_STATE_HOME?.trim()
  if (xdg) return xdg
  const home = env.HOME?.trim() || homedir()
  return join(home, ".local", "state")
}

/** Resolve the opaque registry scope key from env (avoids duplicating registry filename outside cmoniq-config). */
export function hookDaemonToolsScope(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CMONIQ_TOOLS_FILE?.trim()
  if (override) return override
  const xdgConfig = env.XDG_CONFIG_HOME?.trim()
  if (xdgConfig) return xdgConfig
  const home = env.HOME?.trim() || homedir()
  return join(home, ".config")
}

/** Resolve the deterministic Unix socket path for a `(stateDir, toolsScope, adapterFactory, moduleUrl)` tuple. */
export function hookDaemonSocketPath(identity: HookDaemonIdentity): string {
  const digest = createHash("sha256")
    .update([identity.stateDir, identity.toolsScope, identity.adapterFactory, identity.moduleUrl].join("\0"))
    .digest("hex")
    .slice(0, 12)
  const preferred = join(identity.stateDir, "ide-adapter", `hd-${digest}.sock`)
  if (Buffer.byteLength(preferred, "utf8") <= MAX_UNIX_SOCKET_PATH_BYTES) {
    return preferred
  }
  const uid = process.getuid?.() ?? 0
  return join(tmpdir(), `cmon-hd-${uid}-${digest}.sock`)
}

/** Convenience resolver deriving the deterministic Unix socket path directly from an environment map. */
export function hookDaemonSocketPathForEnv(
  adapterFactory: string,
  moduleUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return hookDaemonSocketPath({
    stateDir: hookDaemonStateDir(env),
    toolsScope: hookDaemonToolsScope(env),
    adapterFactory,
    moduleUrl,
  })
}

/** Compute a deterministic stat fingerprint of one filesystem path (following atomic version symlinks). */
function statToken(filePath: string): string {
  if (!existsSync(filePath)) return `${filePath}:missing`
  try {
    const resolved = realpathSync(filePath)
    const info = statSync(resolved)
    return `${filePath}->${resolved}:${info.mtimeMs}:${info.size}`
  } catch {
    return `${filePath}:unreadable`
  }
}

/**
 * Compute a lightweight fingerprint covering the interface build, `cmoniq-tools.json`, every
 * registered IDE hook module, and rattorney's user config/charter files.
 *
 * Any build swap (`SRQ-AIA-006`), registry edit, or feature-toggle change alters the fingerprint
 * so the warm daemon self-invalidates instead of serving stale code or configuration.
 */
export function collectDaemonFingerprint(
  modulePath: string,
  hookEntries: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const toolsFile = cmoniqToolsPath(env)
  const configHome = env.XDG_CONFIG_HOME?.trim() || join(env.HOME?.trim() || homedir(), ".config")
  const rattorneyDir = env.RATTORNEY_CONFIG_DIR?.trim() || join(configHome, "rattorney")
  const watched = [
    modulePath,
    toolsFile,
    join(rattorneyDir, "config.json"),
    join(rattorneyDir, "charter.json"),
    ...new Set(hookEntries),
  ].sort()
  return watched.map(statToken).join("\n")
}

/** Pick only the declared hook-relevant environment keys from `env`. */
export function pickForwardedEnv(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const picked: Record<string, string | undefined> = {}
  for (const key of FORWARDED_ENV_KEYS) {
    if (env[key] !== undefined) picked[key] = env[key]
  }
  return picked
}
