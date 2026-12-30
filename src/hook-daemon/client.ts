import { createConnection } from "node:net"
import {
  DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS,
  type HookDaemonRequest,
  type HookDaemonResponse,
} from "./protocol.js"

/** Outcome of one thin-client round-trip to the warm hook daemon. */
export type HookDaemonClientOutcome =
  | { readonly status: "answered"; readonly stdout: string }
  | { readonly status: "stale" }
  | { readonly status: "unavailable"; readonly code?: string; readonly reason: string }

/**
 * Send one NDJSON hook request over a local Unix socket to the warm hook daemon.
 *
 * Always resolves cleanly without throwing so callers can fail open to direct cold execution.
 */
export function sendHookToDaemon(
  socketPath: string,
  request: HookDaemonRequest,
  timeoutMs: number = DEFAULT_HOOK_DAEMON_CLIENT_TIMEOUT_MS,
): Promise<HookDaemonClientOutcome> {
  return new Promise((resolve) => {
    let settled = false
    let buffer = ""
    const done = (outcome: HookDaemonClientOutcome): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(outcome)
    }

    // connection: outside — the hook daemon of ide-adapter itself
    const socket = createConnection(socketPath)
    const timer = setTimeout(() => {
      done({ status: "unavailable", code: "ETIMEDOUT", reason: `hook daemon timed out after ${timeoutMs}ms` })
    }, timeoutMs)

    socket.on("connect", () => {
      socket.write(`${JSON.stringify(request)}\n`)
    })

    socket.on("data", (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8")
      const newline = buffer.indexOf("\n")
      if (newline < 0) return
      const line = buffer.slice(0, newline).trim()
      if (!line) return
      try {
        const parsed = JSON.parse(line) as HookDaemonResponse
        if (parsed.stale) {
          done({ status: "stale" })
          return
        }
        if (parsed.ok) {
          done({ status: "answered", stdout: typeof parsed.stdout === "string" ? parsed.stdout : "" })
          return
        }
        done({ status: "unavailable", reason: parsed.error ?? "daemon returned ok=false" })
      } catch (err) {
        done({
          status: "unavailable",
          reason: err instanceof Error ? err.message : "malformed daemon response",
        })
      }
    })

    socket.on("error", (err: NodeJS.ErrnoException) => {
      done({ status: "unavailable", code: err.code, reason: err.message })
    })

    socket.on("end", () => {
      done({ status: "unavailable", reason: "hook daemon closed connection without answering" })
    })
  })
}
