/**
 * Subprocess pipe forwarding normalized quota snapshots from `ide-adapter quota ingest` into
 * `quotapus sync-quota --from-stdin` (so `quotapus` remains the single owner of remote target
 * resolution, bearer auth, persistence, and rizzstructions advice publishing).
 */

import { spawn } from "node:child_process"
import { prepareCommandInvocation } from "@cmoniq/cmoniq-config"
import { connectTo } from "@cmoniq/cmoniq-logging"
import type { NormalizedQuotaSnapshot } from "./types.js"

/** Default timeout when forwarding a normalized quota snapshot to `quotapus`. */
export const DEFAULT_QUOTAPUS_PIPE_TIMEOUT_MS = 10_000

/** Short timeout used for interactive statusLine updates so the IDE TUI never blocks. */
export const STATUSLINE_PIPE_TIMEOUT_MS = 2_500

/** Options for piping a normalized snapshot to `quotapus sync-quota --from-stdin`. */
export interface PipeSnapshotToQuotapusOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly quotapusBin?: string
  readonly machineId?: string
  readonly configPath?: string
  readonly timeoutMs?: number
}

/** Result of piping a normalized snapshot into `quotapus`. */
export type PipeSnapshotResult =
  | { readonly ok: true; readonly recordedHistory?: boolean; readonly stdout: string }
  | { readonly ok: false; readonly reason: string }

/** Pipe one normalized quota snapshot JSON object into `quotapus sync-quota --from-stdin`. */
export async function pipeSnapshotToQuotapus(
  snapshot: NormalizedQuotaSnapshot,
  options: PipeSnapshotToQuotapusOptions = {},
): Promise<PipeSnapshotResult> {
  const env = options.env ?? process.env
  const bin = options.quotapusBin?.trim() || env.IDE_ADAPTER_QUOTAPUS_BIN?.trim() || "quotapus"
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUOTAPUS_PIPE_TIMEOUT_MS
  const args = ["sync-quota", "--from-stdin", "--json"]
  if (options.machineId) args.push("--machine", options.machineId)
  if (options.configPath) args.push("--config", options.configPath)

  return await new Promise<PipeSnapshotResult>((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const finish = (result: PipeSnapshotResult): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }

    let prepared
    try {
      prepared = prepareCommandInvocation(bin, args, { env })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      finish({ ok: false, reason: `failed to prepare ${bin} invocation: ${msg}` })
      return
    }

    let child
    try {
      connectTo("quotapus", "cli")
      child = spawn(prepared.command, prepared.args, {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsVerbatimArguments: prepared.windowsVerbatimArguments,
        windowsHide: prepared.windowsHide,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      finish({ ok: false, reason: `failed to start ${bin}: ${msg}` })
      return
    }

    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length + chunk.length <= 262_144) stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length + chunk.length <= 16_384) stderr += chunk
    })
    child.stdin.on("error", () => {
      // Ignore EPIPE when child exits early.
    })

    timer = setTimeout(() => {
      child.kill("SIGTERM")
      finish({ ok: false, reason: `${bin} sync-quota --from-stdin timed out after ${timeoutMs}ms` })
    }, timeoutMs)

    child.on("error", (err) => {
      finish({ ok: false, reason: `failed to run ${bin}: ${err.message}` })
    })
    child.on("close", (code) => {
      if (code !== 0) {
        const detail = stderr.trim().split("\n")[0] || `exit code ${code}`
        finish({ ok: false, reason: `${bin} sync-quota --from-stdin failed (${detail})` })
        return
      }
      let recordedHistory: boolean | undefined
      try {
        const parsed = JSON.parse(stdout) as { recordedHistory?: unknown }
        if (typeof parsed.recordedHistory === "boolean") recordedHistory = parsed.recordedHistory
      } catch {
        // Non-JSON stdout still counts as exit 0.
      }
      finish({
        ok: true,
        ...(recordedHistory !== undefined ? { recordedHistory } : {}),
        stdout,
      })
    })

    child.stdin.write(JSON.stringify(snapshot))
    child.stdin.end()
  })
}
