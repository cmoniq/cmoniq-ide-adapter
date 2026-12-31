/**
 * Streaming stdin ingestion runners for `ide-adapter quota ingest`.
 *
 * Parses Claude Code `statusLine` JSON or headless `stream-json` NDJSON within bounded byte
 * limits, strips local IDE paths/transcripts, and forwards normalized snapshots to
 * `quotapus sync-quota --from-stdin`.
 */

import { hostname } from "node:os"
import {
  formatClaudeStatusLine,
  parseClaudeStatusLineInput,
} from "./claude-statusline-parser.js"
import { streamClaudeStreamJson } from "./claude-stream-parser.js"
import {
  DEFAULT_QUOTAPUS_PIPE_TIMEOUT_MS,
  STATUSLINE_PIPE_TIMEOUT_MS,
  pipeSnapshotToQuotapus,
  type PipeSnapshotToQuotapusOptions,
} from "./quotapus-pipe.js"

/** Maximum bytes accepted on stdin for `--format statusline` (256 KiB). */
export const MAX_STATUSLINE_STDIN_BYTES = 262_144

/** Maximum bytes accepted on stdin for `--format stream-json` (4 MiB). */
export const MAX_STREAM_JSON_STDIN_BYTES = 4 * 1024 * 1024

/** Options for executing `ide-adapter quota ingest`. */
export interface RunQuotaIngestOptions {
  readonly format: "statusline" | "stream-json"
  readonly printStatus: boolean
  readonly machineId?: string
  readonly configPath?: string
  readonly stdoutOnly: boolean
  readonly dryRun: boolean
  readonly json: boolean
  readonly env: NodeJS.ProcessEnv
  readonly stdin?: AsyncIterable<Buffer | string>
  readonly pipeOptions?: Omit<PipeSnapshotToQuotapusOptions, "env" | "machineId" | "configPath" | "timeoutMs">
  readonly now?: () => Date
}

/** Run `ide-adapter quota ingest` for statusline or stream-json input. */
export async function runQuotaIngest(options: RunQuotaIngestOptions): Promise<number> {
  const stdinStream = options.stdin ?? process.stdin
  const readAt = (options.now ?? (() => new Date()))().toISOString()
  const machineId = options.machineId ?? hostname()

  if (options.format === "statusline") {
    return await runStatusLineIngest(options, stdinStream, readAt, machineId)
  }
  return await runStreamJsonIngest(options, stdinStream, readAt, machineId)
}

async function runStatusLineIngest(
  options: RunQuotaIngestOptions,
  stdinStream: AsyncIterable<Buffer | string>,
  readAt: string,
  machineId: string,
): Promise<number> {
  const stdinResult = await readStreamBounded(stdinStream, MAX_STATUSLINE_STDIN_BYTES)
  if (!stdinResult.ok) {
    if (options.printStatus) return 0
    process.stderr.write(`ERROR: ${stdinResult.reason}\n`)
    return 1
  }
  const statusParsed = parseClaudeStatusLineInput(stdinResult.value, readAt, machineId)
  if (!statusParsed.ok) {
    if (options.printStatus) return 0
    process.stderr.write(`REFUSED: ${statusParsed.reason}\n`)
    return 1
  }
  if (statusParsed.empty) {
    if (options.json) {
      process.stdout.write(
        `${JSON.stringify({ ok: true, skipped: true, reason: statusParsed.reason }, null, 2)}\n`,
      )
    }
    return 0
  }

  const snapshot = statusParsed.snapshot
  const statusText = formatClaudeStatusLine(snapshot.windows)

  if (options.stdoutOnly) {
    process.stdout.write(`${JSON.stringify(snapshot)}\n`)
    return 0
  }
  if (options.dryRun) {
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ dryRun: true, snapshot }, null, 2)}\n`)
    } else {
      process.stdout.write(`${options.printStatus ? statusText : `dry-run: ${statusText}`}\n`)
    }
    return 0
  }

  const push = await pipeSnapshotToQuotapus(snapshot, {
    ...options.pipeOptions,
    env: options.env,
    machineId,
    ...(options.configPath ? { configPath: options.configPath } : {}),
    timeoutMs: options.printStatus ? STATUSLINE_PIPE_TIMEOUT_MS : DEFAULT_QUOTAPUS_PIPE_TIMEOUT_MS,
  })
  if (!push.ok) {
    if (options.printStatus) {
      // Fail open for Claude Code's TUI status bar so unreachable quotapus never blocks the editor.
      process.stdout.write(`${statusText}\n`)
      return 0
    }
    process.stderr.write(`ERROR: failed to forward claude quota to quotapus: ${push.reason}\n`)
    return 1
  }
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, recordedHistory: push.recordedHistory ?? false, snapshot }, null, 2)}\n`,
    )
  } else {
    process.stdout.write(`${options.printStatus ? statusText : `claude: synced (${statusText})`}\n`)
  }
  return 0
}

async function runStreamJsonIngest(
  options: RunQuotaIngestOptions,
  stdinStream: AsyncIterable<Buffer | string>,
  readAt: string,
  machineId: string,
): Promise<number> {
  const streamParsed = await streamClaudeStreamJson(stdinStream, {
    maxBytes: MAX_STREAM_JSON_STDIN_BYTES,
    readAt,
    sourceMachine: machineId,
  })
  if (!streamParsed.ok) {
    const isSizeError = /maximum size/i.test(streamParsed.reason)
    process.stderr.write(`${isSizeError ? "ERROR" : "REFUSED"}: ${streamParsed.reason}\n`)
    return 1
  }

  const snapshot = streamParsed.value
  const statusText = formatClaudeStatusLine(snapshot.windows)

  if (options.stdoutOnly) {
    process.stdout.write(`${JSON.stringify(snapshot)}\n`)
    return 0
  }
  if (options.dryRun) {
    process.stdout.write(
      `${options.json ? JSON.stringify({ dryRun: true, snapshot }, null, 2) : `dry-run: ${statusText}`}\n`,
    )
    return 0
  }

  const push = await pipeSnapshotToQuotapus(snapshot, {
    ...options.pipeOptions,
    env: options.env,
    machineId,
    ...(options.configPath ? { configPath: options.configPath } : {}),
    timeoutMs: DEFAULT_QUOTAPUS_PIPE_TIMEOUT_MS,
  })
  if (!push.ok) {
    process.stderr.write(`ERROR: failed to forward claude quota to quotapus: ${push.reason}\n`)
    return 1
  }
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({ ok: true, recordedHistory: push.recordedHistory ?? false, snapshot }, null, 2)}\n`,
    )
  } else {
    process.stdout.write(`claude: synced (${statusText})\n`)
  }
  return 0
}

async function readStreamBounded(
  stream: AsyncIterable<Buffer | string>,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: string }> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")
    total += buf.length
    if (total > maxBytes) {
      return { ok: false, reason: `stdin payload exceeds maximum size of ${maxBytes} bytes` }
    }
    chunks.push(buf)
  }
  return { ok: true, value: Buffer.concat(chunks).toString("utf8") }
}
