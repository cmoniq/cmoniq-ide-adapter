#!/usr/bin/env node
/**
 * Detached background daemon entrypoint for subprocess-per-hook IDE slots.
 *
 * Spawned lazily by `agentic-ide-hook.mjs` on a cold miss and auto-exits after idle timeout
 * or whenever the interface build, `cmoniq-tools.json`, or registered tool entries change.
 */
import { DEFAULT_HOOK_DAEMON_IDLE_MS, HOOK_DAEMON_IDLE_ENV } from "./protocol.js"
import { startHookDaemon } from "./server.js"
import { HookDaemonAlreadyRunningError } from "./singleton-lock.js"

function parseArgs(argv: readonly string[]): {
  socketPath: string
  modulePath: string
  adapterFactory: string
} {
  let socketPath = ""
  let modulePath = ""
  let adapterFactory = ""
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i]
    const value = argv[i + 1] ?? ""
    if (flag === "--socket") {
      socketPath = value
      i += 1
    } else if (flag === "--module") {
      modulePath = value
      i += 1
    } else if (flag === "--adapter") {
      adapterFactory = value
      i += 1
    }
  }
  if (!socketPath || !modulePath || !adapterFactory) {
    throw new Error("cli-daemon requires --socket, --module, and --adapter")
  }
  return { socketPath, modulePath, adapterFactory }
}

function resolveIdleMs(): number {
  const raw = process.env[HOOK_DAEMON_IDLE_ENV]?.trim()
  if (!raw) return DEFAULT_HOOK_DAEMON_IDLE_MS
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_HOOK_DAEMON_IDLE_MS
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const handle = await startHookDaemon({
    socketPath: args.socketPath,
    modulePath: args.modulePath,
    adapterFactory: args.adapterFactory,
    idleTimeoutMs: resolveIdleMs(),
    onShutdown: () => {
      process.exit(0)
    },
  })
  const cleanup = (): void => {
    void handle.stop().finally(() => process.exit(0))
  }
  process.once("SIGTERM", cleanup)
  process.once("SIGINT", cleanup)
}

main().catch((err) => {
  if (err instanceof HookDaemonAlreadyRunningError || (err as NodeJS.ErrnoException)?.code === "EALREADY") {
    process.exit(0)
  }
  process.exit(1)
})
