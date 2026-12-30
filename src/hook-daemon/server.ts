import { chmodSync, existsSync, mkdirSync, unlinkSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { dirname } from "node:path"
import { pathToFileURL } from "node:url"
import type { Adapter } from "../adapter.js"
import { loadRegisteredIdeTools, readRegisteredIdeHooks } from "../manifest.js"
import { CLAUDE_ENV_FILE, writeSessionEnv } from "../programs/claude-code-session-env.js"
import { createHookToolHost } from "../programs/hook-host.js"
import { resolveIdePid } from "../resolve-ide-pid.js"
import { runHook } from "../runner.js"
import type { Tool } from "../tool.js"
import { createAgentSettingsTool } from "../tools/agent-settings.js"
import { createLifecycleEventsTool } from "../tools/lifecycle-events-logging.js"
import { createTelemetryUsageTool } from "../tools/telemetry-usage.js"
import {
  collectDaemonFingerprint,
  DEFAULT_HOOK_DAEMON_IDLE_MS,
  FORWARDED_ENV_KEYS,
  HOOK_DAEMON_PROTOCOL_VERSION,
  type HookDaemonRequest,
  type HookDaemonResponse,
} from "./protocol.js"
import {
  acquireDaemonLock,
  type FileIdentity,
  hookDaemonLockPath,
  hookDaemonSpawnGatePath,
  safeUnlinkIfSameInode,
  sameFileIdentity,
  statFileIdentity,
} from "./singleton-lock.js"

/** Maximum distinct workspace tool sets cached in memory by one daemon process. */
const MAX_CACHED_WORKSPACES = 8

/** Configuration for starting one warm Unix-socket hook daemon. */
export interface StartHookDaemonOptions {
  /** Absolute path to the Unix domain socket to listen on. */
  readonly socketPath: string
  /** Absolute path to the `@cmoniq/cmoniq-ide-adapter` entrypoint (`dist/src/index.js`). */
  readonly modulePath: string
  /** Name of the adapter factory export (`createClaudeCodeAdapter`, `createAntigravityAdapter`, `createCodexAdapter`). */
  readonly adapterFactory: string
  /** Environment snapshot active when the daemon starts. */
  readonly env?: NodeJS.ProcessEnv
  /** Idle auto-shutdown duration in milliseconds (defaults to 10 minutes). */
  readonly idleTimeoutMs?: number
  /** Optional callback invoked when the daemon decides to stop (stale build or idle timeout). */
  readonly onShutdown?: (reason: "idle" | "stale" | "closed") => void
}

/** Live handle for a running warm hook daemon. */
export interface HookDaemonHandle {
  readonly socketPath: string
  readonly stop: () => Promise<void>
}

interface InterfaceModuleLike {
  readonly [factory: string]: unknown
}

/** Temporarily overlay request-scoped environment variables and restore the originals afterwards. */
async function withScopedEnv<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = new Map<string, string | undefined>()
  for (const key of FORWARDED_ENV_KEYS) {
    previous.set(key, process.env[key])
    if (overrides[key] === undefined) delete process.env[key]
    else process.env[key] = overrides[key]
  }
  try {
    return await fn()
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** Temporarily switch `process.cwd()` to `targetDir` when it exists and restore afterwards. */
async function withScopedCwd<T>(targetDir: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.cwd()
  let changed = false
  if (targetDir && targetDir !== previous && existsSync(targetDir)) {
    try {
      process.chdir(targetDir)
      changed = true
    } catch {
      // Keep inherited cwd if target cannot be entered.
    }
  }
  try {
    return await fn()
  } finally {
    if (changed) {
      try {
        process.chdir(previous)
      } catch {
        // Ignore if previous cwd was removed.
      }
    }
  }
}

function writeResponse(socket: Socket, response: HookDaemonResponse): void {
  if (!socket.destroyed && socket.writable) {
    socket.end(`${JSON.stringify(response)}\n`)
  }
}

function safeUnlink(socketPath: string): void {
  try {
    if (existsSync(socketPath)) unlinkSync(socketPath)
  } catch {
    // Best-effort cleanup.
  }
}

/** Interval for checking whether our bound Unix socket inode was replaced or unlinked externally. */
const SOCKET_OWNERSHIP_CHECK_MS = 30_000

/**
 * Start a warm Unix-socket hook daemon that keeps `@cmoniq/cmoniq-ide-adapter` and every
 * registered IDE hook module loaded across consecutive hook invocations.
 *
 * Enforces single-instance ownership per `socketPath` via an atomic lockfile acquired before
 * importing heavy hook modules or touching the socket, and only ever unlinks its own inode.
 * Requests are serialized via a per-daemon promise queue so concurrent parallel tool hooks
 * never race on `process.cwd()` or scoped env vars. Every request verifies build/config
 * mtimes before running and responds `{ ok: false, stale: true }` on drift.
 */
export async function startHookDaemon(options: StartHookDaemonOptions): Promise<HookDaemonHandle> {
  const lock = acquireDaemonLock(hookDaemonLockPath(options.socketPath))
  // Once the authoritative lock is held, clear any client-side spawn gate so stale reloads respawn cleanly.
  safeUnlink(hookDaemonSpawnGatePath(options.socketPath))
  try {
    return await startLockedHookDaemon(options, lock)
  } catch (err) {
    lock.release()
    throw err
  }
}

async function startLockedHookDaemon(
  options: StartHookDaemonOptions,
  lock: ReturnType<typeof acquireDaemonLock>,
): Promise<HookDaemonHandle> {
  const baseEnv = options.env ?? process.env
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_HOOK_DAEMON_IDLE_MS
  // connection: outside — a module of ide-adapter itself
  const interfaceMod = (await import(pathToFileURL(options.modulePath).href)) as InterfaceModuleLike
  const factoryFn = interfaceMod[options.adapterFactory]
  if (typeof factoryFn !== "function") {
    throw new Error(`hook daemon could not find adapter factory "${options.adapterFactory}" in ${options.modulePath}`)
  }
  const adapter = (factoryFn as () => Adapter)()

  const initialHooks = readRegisteredIdeHooks({ env: baseEnv })
  const watchedEntries = initialHooks.map((hook) => hook.entry)
  const startupFingerprint = collectDaemonFingerprint(options.modulePath, watchedEntries, baseEnv)
  const toolsByCwd = new Map<string, readonly Tool[]>()

  async function toolsForWorkspace(cwd: string): Promise<readonly Tool[]> {
    const key = cwd || process.cwd()
    const cached = toolsByCwd.get(key)
    if (cached) return cached
    const loaded: Tool[] = [
      createLifecycleEventsTool(),
      createTelemetryUsageTool(),
      createAgentSettingsTool(),
      ...(await loadRegisteredIdeTools({ env: process.env })),
    ]
    if (adapter.ide !== "opencode") {
      const toolHost = createHookToolHost(adapter.ide, { fallbackDirectory: key })
      for (const tool of loaded) tool.attach?.(toolHost)
    }
    if (toolsByCwd.size >= MAX_CACHED_WORKSPACES) {
      const oldest = toolsByCwd.keys().next().value
      if (oldest !== undefined) toolsByCwd.delete(oldest)
    }
    toolsByCwd.set(key, loaded)
    return loaded
  }

  let closed = false
  let queue: Promise<void> = Promise.resolve()
  let idleTimer: NodeJS.Timeout | undefined
  let ownershipTimer: NodeJS.Timeout | undefined
  let ownedSocketIdentity: FileIdentity | undefined
  let server: Server | undefined
  const activeSockets = new Set<Socket>()

  const stopWithReason = async (reason: "idle" | "stale" | "closed"): Promise<void> => {
    if (closed) return
    closed = true
    if (idleTimer) clearTimeout(idleTimer)
    if (ownershipTimer) clearInterval(ownershipTimer)

    // Check socket inode ownership BEFORE closing `server`: libuv's `uv_pipe_close()`
    // unconditionally unlinks the bound path on `server.close()`, so if another process has
    // already replaced `options.socketPath` with a different inode we must unref instead of
    // calling `server.close()` to avoid deleting the replacement socket.
    const ownsSocket = sameFileIdentity(statFileIdentity(options.socketPath), ownedSocketIdentity)

    if (server && ownsSocket) {
      await new Promise<void>((resolve) => {
        let settled = false
        const finish = (): void => {
          if (settled) return
          settled = true
          clearTimeout(forceTimer)
          resolve()
        }
        const forceTimer = setTimeout(() => {
          for (const sock of activeSockets) sock.destroy()
          finish()
        }, 250)
        forceTimer.unref()
        server!.close(() => finish())
        for (const sock of activeSockets) {
          if (!sock.writableEnded) sock.end()
          else sock.destroy()
        }
      })
      safeUnlinkIfSameInode(options.socketPath, ownedSocketIdentity)
    } else {
      for (const sock of activeSockets) sock.destroy()
      server?.unref()
    }

    lock.release()
    options.onShutdown?.(reason)
  }

  const resetIdleTimer = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    if (idleTimeoutMs <= 0) return
    idleTimer = setTimeout(() => {
      void stopWithReason("idle")
    }, idleTimeoutMs)
    idleTimer.unref()
  }

  async function processRequest(req: HookDaemonRequest): Promise<HookDaemonResponse> {
    if (req.protocol !== HOOK_DAEMON_PROTOCOL_VERSION || req.adapterFactory !== options.adapterFactory) {
      return { ok: false, stale: true }
    }
    const currentHooks = readRegisteredIdeHooks({ env: req.env })
    const currentEntries = [...new Set([...watchedEntries, ...currentHooks.map((h) => h.entry)])]
    const currentFingerprint = collectDaemonFingerprint(options.modulePath, currentEntries, req.env)
    if (currentFingerprint !== startupFingerprint) {
      return { ok: false, stale: true }
    }

    return await withScopedEnv(req.env, async () =>
      withScopedCwd(req.cwd, async () => {
        if (options.adapterFactory === "createClaudeCodeAdapter") {
          const record = req.payload as { hook_event_name?: unknown; session_id?: unknown } | null
          const envFile = req.env[CLAUDE_ENV_FILE]
          if (
            record &&
            record.hook_event_name === "SessionStart" &&
            typeof record.session_id === "string" &&
            record.session_id &&
            envFile
          ) {
            try {
              writeSessionEnv(record.session_id, envFile)
            } catch {
              // Fail open: a session that cannot name itself keeps existing behavior.
            }
          }
        }
        const tools = await toolsForWorkspace(req.cwd)
        const idePid = resolveIdePid(adapter.ide, {
          selfPid: req.clientPid,
          parentPid: req.clientPpid,
        })
        const result = await runHook({
          adapter,
          tools,
          payload: req.payload,
          ...(idePid === undefined ? {} : { idePid }),
        })
        return { ok: true, stdout: result.stdout }
      }),
    )
  }

  mkdirSync(dirname(options.socketPath), { recursive: true, mode: 0o700 })
  safeUnlink(options.socketPath)

  server = createServer((socket) => {
    activeSockets.add(socket)
    socket.once("close", () => {
      activeSockets.delete(socket)
    })
    let buffer = ""
    socket.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const newline = buffer.indexOf("\n")
      if (newline < 0) return
      const line = buffer.slice(0, newline).trim()
      if (!line) {
        writeResponse(socket, { ok: false, error: "empty request" })
        return
      }
      let req: HookDaemonRequest
      try {
        req = JSON.parse(line) as HookDaemonRequest
      } catch (err) {
        writeResponse(socket, { ok: false, error: err instanceof Error ? err.message : "invalid JSON" })
        return
      }
      resetIdleTimer()
      queue = queue
        .then(async () => {
          const response = await processRequest(req)
          writeResponse(socket, response)
          if (response.stale) {
            void stopWithReason("stale")
          }
        })
        .catch((err) => {
          writeResponse(socket, {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        })
    })
  })

  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject)
    server!.listen(options.socketPath, () => {
      server!.removeListener("error", reject)
      try {
        chmodSync(options.socketPath, 0o600)
      } catch {
        // Best-effort permission hardening.
      }
      ownedSocketIdentity = statFileIdentity(options.socketPath)
      resolve()
    })
  })

  if (idleTimeoutMs > 5000) {
    ownershipTimer = setInterval(() => {
      if (!sameFileIdentity(statFileIdentity(options.socketPath), ownedSocketIdentity)) {
        void stopWithReason("closed")
      }
    }, SOCKET_OWNERSHIP_CHECK_MS)
    ownershipTimer.unref()
  }

  resetIdleTimer()

  return {
    socketPath: options.socketPath,
    stop: () => stopWithReason("closed"),
  }
}
