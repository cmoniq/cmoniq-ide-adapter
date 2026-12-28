/**
 * The lifecycle event log, as a tool of the interface.
 *
 * The tool observes the events of a session and writes one line per event into a log that
 * rotates. The log is one log for every agentic IDE and every line names the IDE the event
 * comes from, so a reader sees the lifecycle of the sessions of the machine in one place.
 *
 * The tool answers with no action: it only observes (the Terms of the interface).
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { Action } from "../actions.js"
import type { Event } from "../events.js"
import type { Tool } from "../tool.js"
import { homeDir } from "../plugin-slot/slot-layout.js"

/** The name of the file the events are written to. */
export const LIFECYCLE_EVENTS_LOG_FILENAME = "lifecycle-events.log"

/** The folder the log of the lifecycle events lives in. */
export const LIFECYCLE_EVENTS_LOG_FOLDER = "ide-adapter"

/** The size the log may reach before it is rotated. */
export const LIFECYCLE_EVENTS_MAX_SIZE_BYTES = 1 * 1024 * 1024

/** The number of the archives the rotation keeps. */
export const LIFECYCLE_EVENTS_MAX_FILES = 30

/** How the tool writes its log. */
export interface LifecycleEventsOptions {
  /** The file the events are written to. The default: the log of the interface in the home. */
  readonly logPath?: string
  /** Optional interactive-activity heartbeat file touched for taskybara D6 preemption. */
  readonly activityPath?: string | null
  /** Where the tool writes what it has to say about its own failures. */
  readonly log?: (line: string) => void
}

/** Default heartbeat file watched by taskybara to pause new batch spawns during interactive work (D6). */
export function interactiveActivityPath(env: NodeJS.ProcessEnv = process.env): string {
  const stateDir = env.XDG_STATE_HOME?.trim() || join(homeDir(env), ".local", "state")
  return join(stateDir, "taskybara", "interactive-activity")
}

/**
 * The file the lifecycle events are written to.
 *
 * The log lives in the state directory of the user, so every agentic IDE of the machine
 * writes into the same log and a reader finds the lifecycle of all of them in one file.
 */
export function lifecycleEventsLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const stateDir = env.XDG_STATE_HOME?.trim() || join(homeDir(env), ".local", "state")
  return join(stateDir, LIFECYCLE_EVENTS_LOG_FOLDER, LIFECYCLE_EVENTS_LOG_FILENAME)
}

/**
 * The lifecycle event log, as a tool of the interface.
 *
 * The tool observes every event it is handed and writes one line per event. It answers with
 * no action: a reader of the log watches the session, the tool never interferes with it.
 */
export function createLifecycleEventsTool(options: LifecycleEventsOptions = {}): Tool {
  const logPath = options.logPath ?? lifecycleEventsLogPath()
  const activityPath = options.activityPath === null ? undefined : (options.activityPath ?? interactiveActivityPath())

  return {
    id: "lifecycle-events-logging",
    observational: true,
    handle(event: Event): readonly Action[] {
      writeLifecycleEvent(logPath, event, options.log)
      if (activityPath && !process.env.TASKYBARA_TASK_ID) {
        try {
          mkdirSync(dirname(activityPath), { recursive: true })
          writeFileSync(activityPath, `${new Date().toISOString()}\n`, "utf8")
        } catch {
          // Never interrupt an interactive session if the heartbeat file cannot be written.
        }
      }
      return []
    },
  }
}

/**
 * One line per event: the time, the name of the tool, the IDE the event comes from, the
 * kind of the event and the session it belongs to. The tool call and the path are named when
 * the event carries them. An observation names the hook and its numbers (SRQ-AIA-008).
 */
export function formatLifecycleEventLine(event: Event, timestamp: string = new Date().toISOString()): string {
  const fields = [`ide=${event.ide}`, `kind=${event.kind}`, `session_id=${event.sessionId}`]
  if (event.kind === "tool.before" || event.kind === "tool.after") {
    fields.push(`tool=${event.tool}`)
    if (event.path) fields.push(`path=${event.path}`)
    if (event.command) fields.push(`command=${event.command}`)
  }
  if (event.kind === "session.end") fields.push(`reason=${event.reason}`)
  if (event.kind === "observation") {
    fields.push(`hook=${event.hook}`)
    for (const [name, value] of Object.entries(event.metrics)) {
      fields.push(`${name}=${value}`)
    }
  }
  return `[${timestamp}] lifecycle-events-logging: ${fields.join(" ")}\n`
}

/**
 * Writes one event into the log and rotates the log when it has grown past its bound.
 *
 * A failure of the log must not stop the session that is observed, so every failure is
 * reported to the caller of the tool and the event is dropped.
 */
export function writeLifecycleEvent(
  logPath: string,
  event: Event,
  log?: (line: string) => void,
): void {
  try {
    mkdirSync(dirname(logPath), { recursive: true })
  } catch (err) {
    report(log, `the folder of the log could not be created: ${err}`)
    return
  }

  try {
    if (existsSync(logPath) && statSync(logPath).size >= LIFECYCLE_EVENTS_MAX_SIZE_BYTES) {
      rotateLifecycleEventsLog(logPath, LIFECYCLE_EVENTS_MAX_FILES)
    }
  } catch (err) {
    report(log, `the size of the log could not be read: ${err}`)
  }

  try {
    appendFileSync(logPath, formatLifecycleEventLine(event))
  } catch (err) {
    report(log, `the event could not be written into the log: ${err}`)
  }
}

/**
 * Rotates the log: the file is renamed into an archive and the newest archives are kept.
 *
 * The rename is one step, so a reader that follows the log while it is rotated reads the
 * file that is in place or the archive that replaces it - never a half written file.
 */
export function rotateLifecycleEventsLog(logPath: string, keep: number): string | undefined {
  const folder = dirname(logPath)
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const archive = join(folder, `lifecycle-events-${stamp}.log`)

  renameSync(logPath, archive)

  const archives = readdirSync(folder)
    .filter((name) => name.startsWith("lifecycle-events-") && name.endsWith(".log"))
    .map((name) => ({ path: join(folder, name), mtime: statSync(join(folder, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)

  for (const old of archives.slice(keep)) {
    try {
      unlinkSync(old.path)
    } catch {
      // Best-effort archive pruning: ignore races if another rotation already removed the archive.
    }
  }

  return archive
}

/** The tool reports what it could not do. */
function report(log: ((line: string) => void) | undefined, message: string): void {
  log?.(`[${new Date().toISOString()}] lifecycle-events-logging: ${message}\n`)
}
