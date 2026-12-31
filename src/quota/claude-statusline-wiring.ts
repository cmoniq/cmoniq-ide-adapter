/**
 * Non-destructive Claude Code `statusLine` wiring in `~/.claude/settings.json`.
 *
 * `ide-adapter` owns IDE-specific config wiring so `quotapus` stays strictly agentic-IDE
 * agnostic. Supports seamless migration from legacy `quotapus sync-quota --from-claude-statusline`
 * entries while never overwriting user-authored custom `statusLine` commands.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir, writeJsonConfigAtomic } from "@cmoniq/cmoniq-config"

/** Canonical Claude Code `statusLine` command managed by `ide-adapter quota wire`. */
export const IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND =
  "ide-adapter quota ingest --ide claude-code --format statusline --print-status"

/** Retired command previously written by `quotapus sync-quota install --claude-statusline`. */
export const LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND =
  "quotapus sync-quota --from-claude-statusline --print-status"

/** Ownership state of Claude Code's `statusLine` entry in `settings.json`. */
export type ClaudeStatusLineState = "ide-adapter" | "legacy-quotapus" | "custom" | "absent"

/** Result of wiring Claude Code's `statusLine` entry. */
export type WireClaudeStatusLineResult =
  | {
      readonly ok: true
      readonly state: "written" | "migrated" | "unchanged"
      readonly settingsPath: string
      readonly command: string
      readonly dryRun: boolean
    }
  | { readonly ok: false; readonly settingsPath: string; readonly reason: string }

/** Result of unwiring Claude Code's `statusLine` entry. */
export interface UnwireClaudeStatusLineResult {
  readonly settingsPath: string
  readonly removed: boolean
  readonly preserved: boolean
  readonly previousState: ClaudeStatusLineState
  readonly dryRun: boolean
}

/** Resolve Claude Code's `settings.json` path (honoring `CLAUDE_CONFIG_DIR`). */
export function claudeQuotaSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  const explicitDir = env.CLAUDE_CONFIG_DIR?.trim()
  if (explicitDir) return join(explicitDir, "settings.json")
  return join(homeDir(env), ".claude", "settings.json")
}

/** Read the current Claude Code `statusLine` ownership state without mutating disk. */
export function readClaudeStatusLineState(settingsFile: string): ClaudeStatusLineState {
  if (!existsSync(settingsFile)) return "absent"
  try {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>
    const statusLine = parsed?.statusLine
    if (statusLine === undefined || statusLine === null) return "absent"
    if (typeof statusLine === "object" && !Array.isArray(statusLine)) {
      const cmd = (statusLine as { command?: unknown }).command
      if (cmd === IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND) return "ide-adapter"
      if (cmd === LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND) return "legacy-quotapus"
    }
    return "custom"
  } catch {
    return "custom"
  }
}

/**
 * Additively wire (or migrate from legacy quotapus) Claude Code's `statusLine` entry.
 *
 * Refuses without modifying disk if a different user-authored `statusLine` is already present.
 */
export function wireClaudeStatusLine(
  settingsFile: string,
  options: { readonly dryRun?: boolean } = {},
): WireClaudeStatusLineResult {
  const dryRun = options.dryRun === true
  let parsed: Record<string, unknown> = {}
  const existed = existsSync(settingsFile)
  if (existed) {
    try {
      const raw = JSON.parse(readFileSync(settingsFile, "utf8")) as unknown
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return { ok: false, settingsPath: settingsFile, reason: `${settingsFile} is not a JSON object` }
      }
      parsed = raw as Record<string, unknown>
    } catch (err) {
      return {
        ok: false,
        settingsPath: settingsFile,
        reason: `${settingsFile} contains invalid JSON (${err instanceof Error ? err.message : String(err)})`,
      }
    }
  }

  const existing = parsed.statusLine
  let state: "written" | "migrated" | "unchanged" = "written"
  if (existing !== undefined && existing !== null) {
    const existingCmd =
      typeof existing === "object" && !Array.isArray(existing)
        ? (existing as { command?: unknown }).command
        : undefined
    if (existingCmd === IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND) {
      return {
        ok: true,
        state: "unchanged",
        settingsPath: settingsFile,
        command: IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND,
        dryRun,
      }
    }
    if (existingCmd === LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND) {
      state = "migrated"
    } else {
      return {
        ok: false,
        settingsPath: settingsFile,
        reason:
          `${settingsFile} already defines a custom statusLine; ide-adapter never overwrites user settings. ` +
          `Pipe Claude's stdin JSON through "${IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND}" inside your existing statusLine script.`,
      }
    }
  }

  if (!dryRun) {
    mkdirSync(dirname(settingsFile), { recursive: true })
    writeJsonConfigAtomic(settingsFile, {
      ...parsed,
      statusLine: { type: "command", command: IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND },
    })
    if (!existed) chmodSync(settingsFile, 0o600)
  }

  return {
    ok: true,
    state,
    settingsPath: settingsFile,
    command: IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND,
    dryRun,
  }
}

/**
 * Remove an `ide-adapter`-managed (or legacy `quotapus`-managed) `statusLine` entry.
 *
 * Preserves custom user-authored `statusLine` entries untouched.
 */
export function unwireClaudeStatusLine(
  settingsFile: string,
  options: { readonly dryRun?: boolean } = {},
): UnwireClaudeStatusLineResult {
  const dryRun = options.dryRun === true
  const previousState = readClaudeStatusLineState(settingsFile)
  if (previousState === "absent") {
    return { settingsPath: settingsFile, removed: false, preserved: false, previousState, dryRun }
  }
  if (previousState === "custom") {
    return { settingsPath: settingsFile, removed: false, preserved: true, previousState, dryRun }
  }
  if (!dryRun) {
    const parsed = JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>
    delete parsed.statusLine
    writeJsonConfigAtomic(settingsFile, parsed)
  }
  return { settingsPath: settingsFile, removed: true, preserved: false, previousState, dryRun }
}
