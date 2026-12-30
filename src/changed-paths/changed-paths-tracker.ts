/**
 * The changed paths of a tool call, seen from the worktree of the session.
 *
 * The tracker takes a snapshot of the worktree of the session before a tool call and another
 * one after it, and the difference is the work of the call. The snapshots live in the state
 * directory of the user, because the hooks of some agentic IDEs run as short-lived
 * processes.
 *
 * The tracker attributes nothing outside the worktree of the session: a change in a checkout
 * that other sessions share is not the work of this session, and git cannot say whose work
 * it is. The same holds for commits of other sessions that a merge, a rebase or a landing
 * brings into the worktree.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { homeDir } from "../plugin-slot/slot-layout.js"
import { pathsOfOwnCommits } from "./own-commits.js"
import { worktreeOfSession } from "./session-worktree.js"
import {
  changedPathsBetween,
  readWorktreeHead,
  readWorktreeState,
} from "./worktree-state.js"

/** The folder the snapshots of the changed paths live in. */
export const CHANGED_PATHS_FOLDER = "ide-adapter/changed-paths"

/** What the tracker remembers about the session between the two calls of a tool. */
interface Snapshot {
  /** The worktree of the session. */
  readonly worktree: string
  /** The directory the session works in - the checkout the worktree belongs to. */
  readonly directory: string
  /** HEAD SHA of the worktree before the call, when available. */
  readonly head?: string
  /** The state of the worktree, as path and fingerprint. */
  readonly files: readonly (readonly [string, string])[]
}

/** The file the snapshot of a session lives in. */
export function changedPathsFile(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
  const stateDir = env.XDG_STATE_HOME?.trim() || join(homeDir(env), ".local", "state")
  return join(stateDir, CHANGED_PATHS_FOLDER, `${sessionId}.json`)
}

/**
 * Take the snapshot of the worktree of the session, before a tool call.
 *
 * Nothing is remembered when the session has no worktree of its own: there is then no
 * boundary to attribute a change to.
 */
export function rememberWorktreeState(
  sessionId: string,
  directory: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!directory) return
  const worktree = worktreeOfSession(sessionId, directory)
  if (!worktree) return
  const state = readWorktreeState(worktree)
  const head = readWorktreeHead(worktree)
  writeSnapshot(changedPathsFile(sessionId, env), {
    worktree,
    directory,
    ...(head === undefined ? {} : { head }),
    files: [...state.entries()],
  })
}

/**
 * Diff the dedicated session worktree before and after a tool call.
 *
 * Returns `undefined` when no pre-call snapshot existed (for example, a shared checkout with
 * no dedicated session worktree), distinguishing "no worktree tracking available" from an
 * authoritative empty diff (`[]`) in a dedicated session worktree.
 */
export function diffWorktreeOfToolCall(
  sessionId: string,
  directory: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] | undefined {
  const file = changedPathsFile(sessionId, env)
  const snapshot = readSnapshot(file)
  if (!snapshot) return undefined
  rmSync(file, { force: true })
  const worktree =
    (directory ? worktreeOfSession(sessionId, directory) : undefined) ?? snapshot.worktree
  if (!existsSync(worktree)) return []
  const after = readWorktreeState(worktree)
  const afterHead = readWorktreeHead(worktree)
  const committedPaths =
    snapshot.head && afterHead && snapshot.head !== afterHead
      ? pathsOfOwnCommits(worktree, snapshot.head, afterHead)
      : []
  return changedPathsBetween(new Map(snapshot.files), after, { worktree, committedPaths })
}

/**
 * The paths the tool call created, changed or deleted in the worktree of the session.
 *
 * The empty list when the session has no worktree of its own, when the snapshot before
 * the call is gone, and when the worktree of the session is gone: a call that runs in a
 * worktree that no longer exists changed no path inside it (SRQ-AIA-011).
 */
export function changedPathsOfToolCall(
  sessionId: string,
  directory: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): readonly string[] {
  return diffWorktreeOfToolCall(sessionId, directory, env) ?? []
}

/** Write the snapshot of a session. */
function writeSnapshot(file: string, snapshot: Snapshot): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(snapshot), "utf8")
}

/** The snapshot of a session; undefined when the session has none. */
function readSnapshot(file: string): Snapshot | undefined {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Snapshot
    if (typeof parsed.worktree !== "string" || !Array.isArray(parsed.files)) return undefined
    return parsed
  } catch {
    return undefined
  }
}
