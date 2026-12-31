/**
 * Pure parser and status-bar formatter for Claude Code `statusLine` stdin JSON.
 *
 * Strictly extracts only numeric `rate_limits.{five_hour,seven_day}` percentages and reset
 * timestamps (dropping `cwd`, `workspace`, `transcript_path`, model info, and all other
 * local IDE fields) into a normalized snapshot for `quotapus sync-quota --from-stdin`.
 */

import type {
  ClaudeStatusLineParseResult,
  NormalizedQuotaWindow,
  QuotaParseResult,
} from "./types.js"

/** Epoch-zero placeholder emitted for an unstarted rolling window. */
const EPOCH_ZERO_MS = 0

/**
 * Parse Claude Code `statusLine` stdin JSON (`rate_limits.{five_hour,seven_day}`).
 *
 * Returns `{ ok: true, empty: true }` when `rate_limits` is absent (normal before a session's
 * first API turn or with raw API keys).
 */
export function parseClaudeStatusLineInput(
  rawText: string,
  readAt: string,
  sourceMachine?: string,
): ClaudeStatusLineParseResult {
  const trimmed = rawText.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: "Claude statusLine stdin produced empty output" }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed) as unknown
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return { ok: false, reason: `Claude statusLine stdin is not valid JSON: ${detail}` }
  }
  if (!isRecord(parsed)) {
    return { ok: false, reason: "Claude statusLine stdin payload must be a JSON object" }
  }

  const rateLimits = parsed.rate_limits
  if (rateLimits === undefined || rateLimits === null) {
    return { ok: true, empty: true, reason: "no rate_limits present in Claude statusLine payload" }
  }
  if (!isRecord(rateLimits)) {
    return { ok: false, reason: "Claude statusLine rate_limits must be an object" }
  }

  const windows: NormalizedQuotaWindow[] = []
  const pairs: readonly [string, string][] = [
    ["five_hour", "5h"],
    ["seven_day", "week"],
  ]
  for (const [field, windowName] of pairs) {
    const bucket = rateLimits[field]
    if (bucket === undefined || bucket === null) continue
    if (!isRecord(bucket)) {
      return { ok: false, reason: `Claude statusLine rate_limits.${field} must be an object` }
    }
    const usedPct = finiteNumber(bucket.used_percentage)
    if (usedPct === undefined || usedPct < 0) {
      return {
        ok: false,
        reason: `Claude statusLine rate_limits.${field}.used_percentage is invalid: ${JSON.stringify(bucket.used_percentage)}`,
      }
    }
    const resetAt = parseOptionalResetTimestamp(bucket.resets_at)
    if (!resetAt.ok) return resetAt
    const shareLeft = roundShare(clampShare(1 - usedPct / 100))
    if (resetAt.value === undefined && shareLeft < 1) {
      return {
        ok: false,
        reason: `Claude statusLine rate_limits.${field} has shareLeft=${shareLeft} without resets_at`,
      }
    }
    windows.push({
      model: "general",
      window: windowName,
      shareLeft,
      ...(resetAt.value !== undefined ? { resetAt: resetAt.value } : {}),
    })
  }

  if (windows.length === 0) {
    return { ok: true, empty: true, reason: "Claude statusLine rate_limits contained no populated windows" }
  }

  return {
    ok: true,
    empty: false,
    snapshot: {
      subscription: "claude",
      label: "Claude",
      source: "claude-statusline",
      ...(sourceMachine ? { sourceMachine } : {}),
      readAt,
      windows,
    },
  }
}

/** Format a concise single-line status string for Claude Code's TUI status bar. */
export function formatClaudeStatusLine(windows: readonly NormalizedQuotaWindow[]): string {
  if (windows.length === 0) return ""
  const parts = windows.map((window) => `${window.window}: ${Math.round(window.shareLeft * 100)}% left`)
  return `Claude ${parts.join(" | ")}`
}

function parseOptionalResetTimestamp(raw: unknown): QuotaParseResult<string | undefined> {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= EPOCH_ZERO_MS) return { ok: true, value: undefined }
    const ms = raw < 1e12 ? raw * 1000 : raw
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) {
      return { ok: false, reason: `invalid reset epoch timestamp: ${raw}` }
    }
    return { ok: true, value: date.toISOString() }
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return { ok: true, value: undefined }
    const ms = Date.parse(trimmed)
    if (Number.isNaN(ms)) {
      return { ok: false, reason: `invalid reset timestamp: ${JSON.stringify(raw)}` }
    }
    if (ms <= EPOCH_ZERO_MS) return { ok: true, value: undefined }
    return { ok: true, value: new Date(ms).toISOString() }
  }
  return { ok: false, reason: `unsupported reset timestamp type: ${JSON.stringify(raw)}` }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function clampShare(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function roundShare(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
