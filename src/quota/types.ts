/**
 * Normalized provider quota snapshot types emitted by `ide-adapter quota` for ingestion
 * by `quotapus sync-quota --from-stdin` or `PUT /v1/limits/:subscription`.
 */

/** One normalized quota window matching quotapus's allowlisted window schema. */
export interface NormalizedQuotaWindow {
  readonly model: string
  readonly window: string
  readonly shareLeft: number
  readonly resetAt?: string
}

/** Normalized quota snapshot ready to pipe into `quotapus sync-quota --from-stdin`. */
export interface NormalizedQuotaSnapshot {
  readonly subscription: string
  readonly label: string
  readonly source: string
  readonly sourceMachine?: string
  readonly readAt: string
  readonly note?: string
  readonly windows: readonly NormalizedQuotaWindow[]
}

/** Outcome of parsing an IDE quota payload or stream. */
export type QuotaParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string }

/** Outcome of parsing a Claude Code `statusLine` stdin JSON payload. */
export type ClaudeStatusLineParseResult =
  | { readonly ok: true; readonly empty: true; readonly reason: string }
  | { readonly ok: true; readonly empty: false; readonly snapshot: NormalizedQuotaSnapshot }
  | { readonly ok: false; readonly reason: string }
