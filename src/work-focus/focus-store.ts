import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { xdgStateHome } from "@cmoniq/cmoniq-config"

const MS_PER_DAY = 24 * 60 * 60 * 1000
/** Days to keep idle per-session work-focus and target state files before pruning. */
export const WORK_FOCUS_KEEP_DAYS = 7
/** Minimum interval between directory sweeps across short-lived hook/CLI processes. */
const WORK_FOCUS_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000
const CLEANUP_MARKER = ".last_cleanup"
/** Machine-wide published ability catalog living alongside per-session focus files: never pruned. */
const ABILITY_CATALOG_FILENAME = "abilities.json"

/**
 * The focus of a session.
 *
 * The focus is what the work of a session needs: the abilities it names and the requests it
 * serves. It lives in the state directory and not in the memory of a process, because the hook
 * of an IDE and the service that delivers the instructions are short-lived processes of their
 * own.
 */
export interface WorkFocus {
  /** The ids of the requests the work serves now. */
  readonly requests: readonly string[]
  /** The abilities the work needs, as `<kind>:<id>`. */
  readonly abilities: readonly string[]
  /** The time the focus was set, in milliseconds since the epoch. */
  readonly setAt: number
  /** The tool calls the session made since the focus was set. */
  readonly toolCalls: number
}

/** The environment variable that names the directory of the focuses. */
export const WORK_FOCUS_STATE_DIR_ENV = "CMONIQ_WORK_FOCUS_STATE_DIR"

/** The directory the focuses live in. */
export function focusStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const named = env[WORK_FOCUS_STATE_DIR_ENV]?.trim()
  if (named) return named
  return join(xdgStateHome(env), "cmoniq", "work-focus")
}

/** The file the focus of one session lives in. */
export function focusFile(session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(focusStateDir(env), `${session}.json`)
}

/**
 * The focus of the session.
 *
 * `undefined` when the session has none - a session without a focus is a session that has not
 * named what its work needs yet.
 */
export function readFocus(session: string, env: NodeJS.ProcessEnv = process.env): WorkFocus | undefined {
  let raw: string
  try {
    raw = readFileSync(focusFile(session, env), "utf8")
  } catch {
    return undefined
  }
  let parsed: Partial<WorkFocus>
  try {
    parsed = JSON.parse(raw) as Partial<WorkFocus>
  } catch {
    return undefined
  }
  if (!parsed || !Array.isArray(parsed.abilities)) return undefined
  return {
    requests: Array.isArray(parsed.requests) ? parsed.requests : [],
    abilities: parsed.abilities,
    setAt: typeof parsed.setAt === "number" ? parsed.setAt : 0,
    toolCalls: typeof parsed.toolCalls === "number" ? parsed.toolCalls : 0,
  }
}

/**
 * Prune idle per-session focus and target state files older than `keepDays`, throttled via
 * `.last_cleanup`. Always preserves `abilities.json` (machine-wide ability catalog) and the
 * active session file being written.
 */
export function pruneStaleFocusFiles(
  stateDir: string,
  options: { readonly nowMs?: number; readonly keepDays?: number; readonly intervalMs?: number; readonly excludeName?: string } = {},
): number {
  const nowMs = options.nowMs ?? Date.now()
  const keepDays = options.keepDays ?? WORK_FOCUS_KEEP_DAYS
  const intervalMs = options.intervalMs ?? WORK_FOCUS_PRUNE_INTERVAL_MS
  if (keepDays <= 0) return 0
  const marker = join(stateDir, CLEANUP_MARKER)
  if (intervalMs > 0) {
    try {
      const last = Number.parseInt(readFileSync(marker, "utf8").trim(), 10)
      if (Number.isFinite(last) && nowMs - last < intervalMs) return 0
    } catch {
      // Missing or unreadable marker: run sweep.
    }
  }
  const cutoff = nowMs - keepDays * MS_PER_DAY
  let removed = 0
  const sweepDir = (dir: string, skipAbilityCatalog: boolean): void => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      if (!name.endsWith(".json")) continue
      if (skipAbilityCatalog && name === ABILITY_CATALOG_FILENAME) continue
      if (name === options.excludeName) continue
      const target = join(dir, name)
      try {
        if (statSync(target).mtimeMs < cutoff) {
          rmSync(target, { force: true })
          removed += 1
        }
      } catch {
        // Concurrent deletion is benign.
      }
    }
  }
  sweepDir(stateDir, true)
  sweepDir(join(stateDir, "targets"), false)
  try {
    writeFileSync(marker, `${nowMs}\n`, "utf8")
  } catch {
    // Best-effort throttling marker.
  }
  return removed
}

/** Write the focus of the session. */
export function writeFocus(
  session: string,
  focus: WorkFocus,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const file = focusFile(session, env)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(focus, null, 2)}\n`, "utf8")
  pruneStaleFocusFiles(focusStateDir(env), { excludeName: basename(file) })
}

/** Remove the focus of the session. */
export function clearFocus(session: string, env: NodeJS.ProcessEnv = process.env): void {
  try {
    rmSync(focusFile(session, env), { force: true })
  } catch {
    // A focus that cannot be removed is a focus that cannot be found either: nothing to do.
  }
}

function bareSessionName(session: string): string {
  const trimmed = session.trim()
  const slash = trimmed.lastIndexOf("/")
  const bare = slash >= 0 ? trimmed.slice(slash + 1).trim() : trimmed
  return bare.replace(/[^a-zA-Z0-9._-]/g, "")
}

/** Cross-IDE state file holding active `target:<id>` project handbooks for a session. */
export function sessionTargetsFile(session: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(focusStateDir(env), "targets", `${bareSessionName(session) || "unknown"}.json`)
}

/** Persist active project handbook IDs for `session` so every IDE preserves `target:<id>` across focus updates. */
export function writeSessionTargets(
  session: string,
  handbooks: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): void {
  const bare = bareSessionName(session)
  if (!bare) return
  const unique = [
    ...new Set(
      handbooks
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id !== "general"),
    ),
  ]
  const file = sessionTargetsFile(bare, env)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify({ handbooks: unique })}\n`, "utf8")
  pruneStaleFocusFiles(focusStateDir(env), { excludeName: basename(file) })
}

/** Read cross-IDE active project handbook IDs (`target:<id>`) recorded for `session`. */
export function readSessionTargets(session: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const bare = bareSessionName(session)
  if (!bare) return []
  let raw: string
  try {
    raw = readFileSync(sessionTargetsFile(bare, env), "utf8")
  } catch {
    return []
  }
  try {
    const parsed = JSON.parse(raw) as { handbooks?: unknown }
    if (!Array.isArray(parsed.handbooks)) return []
    return parsed.handbooks
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0 && id.trim() !== "general")
      .map((id) => (id.trim().startsWith("target:") ? id.trim() : `target:${id.trim()}`))
  } catch {
    return []
  }
}

/** Count one tool call of the session and return the number of calls since the focus was set. */
export function countToolCall(session: string, env: NodeJS.ProcessEnv = process.env): number {
  const focus = readFocus(session, env)
  if (!focus) return 0
  const counted: WorkFocus = { ...focus, toolCalls: focus.toolCalls + 1 }
  writeFocus(session, counted, env)
  return counted.toolCalls
}

/** The rules that tell a focus from a stale one. */
export interface FocusStaleness {
  /** The ids of the requests that are closed. */
  readonly closedRequests: readonly string[]
  /** The number of tool calls a focus survives. */
  readonly maxToolCalls: number
}

/**
 * Whether the focus is stale.
 *
 * A focus is stale when the work it names is over: every request it serves is closed, or the
 * session has made more tool calls than a focus survives. A session without a focus has a stale
 * focus - there is nothing that holds.
 */
export function focusIsStale(
  focus: WorkFocus | undefined,
  staleness: FocusStaleness,
): boolean {
  if (!focus) return true
  if (focus.requests.length > 0) {
    const open = focus.requests.filter((id) => !staleness.closedRequests.includes(id))
    if (open.length === 0) return true
  }
  return focus.toolCalls >= staleness.maxToolCalls
}
