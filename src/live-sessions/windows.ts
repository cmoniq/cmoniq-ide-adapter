import type { ProcessInfo } from "../resolve-ide-pid.js"
import { WMCTRL_WINDOW_ID_RE } from "./types.js"

/** Maximum procfs ancestor hops when tracing an agent process up to its owning X11 window. */
const MAX_WINDOW_ANCESTOR_HOPS = 16

/** Parsed desktop window row from `wmctrl -lp`. */
export interface WmctrlWindow {
  readonly id: string
  readonly desktop: string
  readonly pid: number
  readonly host: string
  readonly title: string
}

/**
 * Parse stdout of `wmctrl -lp` (`<hexId> <desktop> <pid> <host> <title...>`).
 * Drops rows without a valid hexadecimal window ID or integer PID.
 */
export function parseWmctrlWindows(stdout: string): WmctrlWindow[] {
  const windows: WmctrlWindow[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^(0x[0-9a-fA-F]+)\s+(\S+)\s+(\d+)\s+(\S+)(?:\s+(.*))?$/.exec(line)
    if (!match) continue
    const id = match[1]!
    if (!WMCTRL_WINDOW_ID_RE.test(id)) continue
    const pid = Number.parseInt(match[3]!, 10)
    if (!Number.isInteger(pid) || pid <= 0) continue
    windows.push({
      id,
      desktop: match[2]!,
      pid,
      host: match[4]!,
      title: (match[5] ?? "").trim(),
    })
  }
  return windows
}

/** Group `wmctrl -lp` windows by their owning X11 client PID. */
export function indexWindowsByPid(windows: readonly WmctrlWindow[]): Map<number, WmctrlWindow[]> {
  const byPid = new Map<number, WmctrlWindow[]>()
  for (const win of windows) {
    const existing = byPid.get(win.pid)
    if (existing) existing.push(win)
    else byPid.set(win.pid, [win])
  }
  return byPid
}

function normalizeTitleNeedle(raw: string | undefined): string | undefined {
  const cleaned = raw?.trim().toLowerCase().replace(/\s+/g, " ")
  if (!cleaned || cleaned.length < 4) return undefined
  return cleaned
}

function pickBestWindow(candidates: readonly WmctrlWindow[], preferredTitle?: string): WmctrlWindow | undefined {
  if (candidates.length === 0) return undefined
  if (candidates.length === 1) return candidates[0]
  const needle = normalizeTitleNeedle(preferredTitle)
  if (needle) {
    const exact = candidates.find((win) => win.title.toLowerCase().includes(needle))
    if (exact) return exact
    const prefix = needle.slice(0, Math.min(24, needle.length))
    const byPrefix = candidates.find((win) => win.title.toLowerCase().includes(prefix))
    if (byPrefix) return byPrefix
  }
  return candidates[0]
}

/**
 * Walk Linux procfs ancestors starting at `pid` to locate an owning X11 window from `wmctrl -lp`.
 * Handles terminal-hosted CLIs (`claude -> bash -> ghostty`) and desktop sidecars (`language_server -> antigravity-app`).
 */
export function findAncestorWindowForPid(
  pid: number,
  windowsByPid: ReadonlyMap<number, readonly WmctrlWindow[]>,
  readProcess: (pid: number) => ProcessInfo | null,
  preferredTitle?: string,
): WmctrlWindow | undefined {
  if (!Number.isInteger(pid) || pid <= 0 || windowsByPid.size === 0) return undefined
  const visited = new Set<number>()
  let cursor = pid
  for (let hop = 0; hop < MAX_WINDOW_ANCESTOR_HOPS; hop += 1) {
    if (!Number.isInteger(cursor) || cursor <= 1 || visited.has(cursor)) break
    visited.add(cursor)
    const direct = windowsByPid.get(cursor)
    if (direct && direct.length > 0) {
      return pickBestWindow(direct, preferredTitle)
    }
    const info = readProcess(cursor)
    if (!info) break
    cursor = info.ppid
  }
  return undefined
}

/**
 * Locate an Antigravity desktop window via recorded `idePid` process ancestry first,
 * falling back to an unambiguous window-title match when `idePid` is absent or stale.
 */
export function findAntigravityWindow(
  windows: readonly WmctrlWindow[],
  windowsByPid: ReadonlyMap<number, readonly WmctrlWindow[]>,
  readProcess: (pid: number) => ProcessInfo | null,
  hint: { readonly idePid?: number; readonly title?: string },
): WmctrlWindow | undefined {
  if (windows.length === 0) return undefined
  if (hint.idePid !== undefined) {
    const byAncestry = findAncestorWindowForPid(hint.idePid, windowsByPid, readProcess, hint.title)
    if (byAncestry) return byAncestry
  }
  const needle = normalizeTitleNeedle(hint.title)
  if (!needle) return undefined
  const titleMatches = windows.filter((win) => win.title.toLowerCase().includes(needle))
  if (titleMatches.length === 1) return titleMatches[0]
  return undefined
}
