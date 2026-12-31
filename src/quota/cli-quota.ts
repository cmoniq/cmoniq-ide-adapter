/**
 * CLI handler for `ide-adapter quota <wire|unwire|status|ingest>`.
 *
 * Owns IDE-specific quota hook/statusLine config wiring (`~/.claude/settings.json`) and
 * dispatches IDE-specific passive quota stream ingestion (`statusline`, `stream-json`).
 */

import {
  IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND,
  claudeQuotaSettingsPath,
  readClaudeStatusLineState,
  unwireClaudeStatusLine,
  wireClaudeStatusLine,
} from "./claude-statusline-wiring.js"
import { runQuotaIngest } from "./quota-ingest.js"
import type { PipeSnapshotToQuotapusOptions } from "./quotapus-pipe.js"

/** IDEs currently supported by `ide-adapter quota`. */
export const QUOTA_SUPPORTED_IDES = ["claude-code"] as const
export type QuotaSupportedIde = (typeof QUOTA_SUPPORTED_IDES)[number]

/** Supported stdin payload formats for `ide-adapter quota ingest`. */
export const QUOTA_INGEST_FORMATS = ["statusline", "stream-json"] as const
export type QuotaIngestFormat = (typeof QUOTA_INGEST_FORMATS)[number]

const QUOTA_SUBCOMMANDS = new Set(["status", "wire", "unwire", "ingest"])

/** Usage text for `ide-adapter quota`. */
export const QUOTA_USAGE = `Usage: ide-adapter quota <command> [options]

Commands:
  status   Inspect IDE quota statusLine wiring state (read-only)
  wire     Non-destructively wire IDE quota statusLine into IDE settings
  unwire   Remove ide-adapter-managed (or legacy quotapus-managed) statusLine
  ingest   Parse IDE quota stream from stdin and forward normalized JSON to quotapus

Options:
  --ide <id>                    Target IDE: ${QUOTA_SUPPORTED_IDES.join(", ")} (default: claude-code)
  --format <statusline|stream-json>  Input format for ingest (required for ingest)
  --print-status                Print concise TUI status line and fail open (statusline only)
  --machine <id>                Machine identifier attached to normalized snapshot
  --config <path>               Explicit quotapus config path forwarded to quotapus
  --stdout                      Print normalized snapshot JSON to stdout without calling quotapus
  --dry-run                     Preview changes or parsed snapshot without writing or pushing
  --json                        Emit machine-readable JSON output
  --help, -h                    Show this usage and exit
`

interface ParsedQuotaArgs {
  readonly subcommand: "status" | "wire" | "unwire" | "ingest"
  readonly ide: QuotaSupportedIde
  readonly format?: QuotaIngestFormat
  readonly printStatus: boolean
  readonly machineId?: string
  readonly configPath?: string
  readonly stdoutOnly: boolean
  readonly dryRun: boolean
  readonly json: boolean
}

function isQuotaSupportedIde(value: string): value is QuotaSupportedIde {
  return (QUOTA_SUPPORTED_IDES as readonly string[]).includes(value)
}

function isQuotaIngestFormat(value: string): value is QuotaIngestFormat {
  return (QUOTA_INGEST_FORMATS as readonly string[]).includes(value)
}

function readNextOptionValue(
  rest: readonly string[],
  index: number,
  flag: string,
): { readonly ok: true; readonly value: string; readonly nextIndex: number } | { readonly ok: false; readonly error: string } {
  const arg = rest[index]!
  if (arg.startsWith(`${flag}=`)) {
    const val = arg.slice(flag.length + 1).trim()
    if (!val) return { ok: false, error: `Missing value for ${flag}. Way out: run "ide-adapter quota --help".` }
    return { ok: true, value: val, nextIndex: index }
  }
  const next = rest[index + 1]
  if (!next || next.startsWith("-")) {
    return { ok: false, error: `Missing value for ${flag}. Way out: run "ide-adapter quota --help".` }
  }
  return { ok: true, value: next.trim(), nextIndex: index + 1 }
}

function parseQuotaArgs(
  argv: readonly string[],
): ParsedQuotaArgs | { readonly error: string } | { readonly help: true } {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === "--help" || subcommand === "-h") return { help: true }
  if (!QUOTA_SUBCOMMANDS.has(subcommand)) {
    return {
      error: `Unknown quota subcommand "${subcommand}". Expected one of: status, wire, unwire, ingest.`,
    }
  }

  let ide: QuotaSupportedIde = "claude-code"
  let format: QuotaIngestFormat | undefined
  let printStatus = false
  let machineId: string | undefined
  let configPath: string | undefined
  let stdoutOnly = false
  let dryRun = false
  let json = false

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!
    if (arg === "--help" || arg === "-h") return { help: true }
    if (arg === "--dry-run") {
      dryRun = true
      continue
    }
    if (arg === "--json") {
      json = true
      continue
    }
    if (arg === "--print-status") {
      printStatus = true
      continue
    }
    if (arg === "--stdout") {
      stdoutOnly = true
      continue
    }
    if (arg === "--ide" || arg.startsWith("--ide=")) {
      const val = readNextOptionValue(rest, i, "--ide")
      if (!val.ok) return { error: val.error }
      i = val.nextIndex
      if (!isQuotaSupportedIde(val.value)) {
        return {
          error: `Unsupported IDE "${val.value}" for quota wiring/ingest. Supported: ${QUOTA_SUPPORTED_IDES.join(", ")}.`,
        }
      }
      ide = val.value
      continue
    }
    if (arg === "--format" || arg.startsWith("--format=")) {
      const val = readNextOptionValue(rest, i, "--format")
      if (!val.ok) return { error: val.error }
      i = val.nextIndex
      if (!isQuotaIngestFormat(val.value)) {
        return {
          error: `Unsupported --format "${val.value}". Expected one of: ${QUOTA_INGEST_FORMATS.join(", ")}.`,
        }
      }
      format = val.value
      continue
    }
    if (arg === "--machine" || arg.startsWith("--machine=")) {
      const val = readNextOptionValue(rest, i, "--machine")
      if (!val.ok) return { error: val.error }
      i = val.nextIndex
      machineId = val.value
      continue
    }
    if (arg === "--config" || arg.startsWith("--config=")) {
      const val = readNextOptionValue(rest, i, "--config")
      if (!val.ok) return { error: val.error }
      i = val.nextIndex
      configPath = val.value
      continue
    }
    return {
      error: `Unknown option "${arg}" for "ide-adapter quota ${subcommand}". Way out: run "ide-adapter quota --help".`,
    }
  }

  if (subcommand !== "ingest") {
    if (format !== undefined) return { error: '--format is only valid with "ide-adapter quota ingest".' }
    if (printStatus) return { error: '--print-status is only valid with "ide-adapter quota ingest --format statusline".' }
    if (stdoutOnly) return { error: '--stdout is only valid with "ide-adapter quota ingest".' }
    if (machineId !== undefined) return { error: '--machine is only valid with "ide-adapter quota ingest".' }
    if (configPath !== undefined) return { error: '--config is only valid with "ide-adapter quota ingest".' }
    if (subcommand === "status" && dryRun) return { error: '--dry-run is not valid with "ide-adapter quota status".' }
  } else {
    if (format === undefined) {
      return {
        error: `Missing required --format <${QUOTA_INGEST_FORMATS.join("|")}> for "ide-adapter quota ingest".`,
      }
    }
    if (printStatus && format !== "statusline") {
      return { error: "--print-status is only valid together with --format statusline." }
    }
  }

  return {
    subcommand: subcommand as ParsedQuotaArgs["subcommand"],
    ide,
    ...(format ? { format } : {}),
    printStatus,
    ...(machineId ? { machineId } : {}),
    ...(configPath ? { configPath } : {}),
    stdoutOnly,
    dryRun,
    json,
  }
}

/** Run synchronous `ide-adapter quota <status|wire|unwire|--help>` subcommands. */
export function runQuotaCliSync(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): number {
  const parsed = parseQuotaArgs(argv)
  if ("help" in parsed) {
    process.stdout.write(QUOTA_USAGE)
    return 0
  }
  if ("error" in parsed) {
    process.stderr.write(`REFUSED: ${parsed.error}\n${QUOTA_USAGE}`)
    return 2
  }
  if (parsed.subcommand === "ingest") {
    process.stderr.write('REFUSED: "ide-adapter quota ingest" must be invoked asynchronously.\n')
    return 2
  }
  return runQuotaSettingsSubcommand(parsed, env)
}

function runQuotaSettingsSubcommand(parsed: ParsedQuotaArgs, env: NodeJS.ProcessEnv): number {
  const settingsPath = claudeQuotaSettingsPath(env)
  if (parsed.subcommand === "status") {
    const state = readClaudeStatusLineState(settingsPath)
    const payload = {
      command: "quota status",
      ide: parsed.ide,
      settingsPath,
      statusLine: state,
      expectedCommand: IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND,
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    } else {
      process.stdout.write(`${parsed.ide} (${settingsPath}): statusLine=${state}\n`)
    }
    return 0
  }

  if (parsed.subcommand === "wire") {
    const outcome = wireClaudeStatusLine(settingsPath, { dryRun: parsed.dryRun })
    if (!outcome.ok) {
      process.stderr.write(`REFUSED: ${outcome.reason}\n`)
      if (parsed.json) {
        process.stdout.write(
          `${JSON.stringify({ command: "quota wire", ok: false, ide: parsed.ide, settingsPath, reason: outcome.reason }, null, 2)}\n`,
        )
      }
      return 1
    }
    if (parsed.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            command: "quota wire",
            ok: true,
            ide: parsed.ide,
            state: outcome.state,
            settingsPath: outcome.settingsPath,
            statusLineCommand: outcome.command,
            dryRun: outcome.dryRun,
          },
          null,
          2,
        )}\n`,
      )
    } else {
      const prefix = parsed.dryRun ? "[dry-run] " : ""
      process.stdout.write(
        `${prefix}${parsed.ide} (${settingsPath}): statusLine ${outcome.state} -> ${outcome.command}\n`,
      )
    }
    return 0
  }

  // unwire
  const outcome = unwireClaudeStatusLine(settingsPath, { dryRun: parsed.dryRun })
  if (parsed.json) {
    process.stdout.write(
      `${JSON.stringify({ command: "quota unwire", ok: true, ide: parsed.ide, ...outcome }, null, 2)}\n`,
    )
  } else {
    const prefix = parsed.dryRun ? "[dry-run] " : ""
    const note = outcome.removed
      ? `removed (${outcome.previousState})`
      : outcome.preserved
        ? "preserved custom user statusLine"
        : "absent"
    process.stdout.write(`${prefix}${parsed.ide} (${settingsPath}): statusLine ${note}\n`)
  }
  return 0
}

/** Dependencies injectable for testing `runQuotaCliAsync`. */
export interface QuotaCliAsyncOptions {
  readonly stdin?: AsyncIterable<Buffer | string>
  readonly pipeOptions?: Omit<PipeSnapshotToQuotapusOptions, "env" | "machineId" | "configPath" | "timeoutMs">
  readonly now?: () => Date
}

/** Run `ide-adapter quota <status|wire|unwire|ingest>` asynchronously. */
export async function runQuotaCliAsync(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  options: QuotaCliAsyncOptions = {},
): Promise<number> {
  const parsed = parseQuotaArgs(argv)
  if ("help" in parsed) {
    process.stdout.write(QUOTA_USAGE)
    return 0
  }
  if ("error" in parsed) {
    process.stderr.write(`REFUSED: ${parsed.error}\n${QUOTA_USAGE}`)
    return 2
  }
  if (parsed.subcommand !== "ingest") {
    return runQuotaSettingsSubcommand(parsed, env)
  }
  return await runQuotaIngest({
    format: parsed.format!,
    printStatus: parsed.printStatus,
    ...(parsed.machineId ? { machineId: parsed.machineId } : {}),
    ...(parsed.configPath ? { configPath: parsed.configPath } : {}),
    stdoutOnly: parsed.stdoutOnly,
    dryRun: parsed.dryRun,
    json: parsed.json,
    env,
    ...(options.stdin ? { stdin: options.stdin } : {}),
    ...(options.pipeOptions ? { pipeOptions: options.pipeOptions } : {}),
    ...(options.now ? { now: options.now } : {}),
  })
}
