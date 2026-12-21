import { readFileSync } from "node:fs"
import { basename } from "node:path"
import type { AgenticIde } from "./events.js"

/** Maximum ancestor hops inspected when locating the owning IDE process. */
const MAX_ANCESTOR_HOPS = 16

/** Minimal process descriptor read from `/proc/<pid>` for ancestry resolution. */
export interface ProcessInfo {
  readonly pid: number
  readonly ppid: number
  readonly comm: string
  readonly argv0?: string
}

/** Injectable dependencies for deterministic process-tree testing across IDEs. */
export interface ResolveIdePidDeps {
  readonly selfPid?: number
  readonly parentPid?: number
  readonly readProcess?: (pid: number) => ProcessInfo | null
}

/** Read process comm, ppid, and argv[0] from Linux procfs, returning null when unavailable. */
export function readLinuxProcess(pid: number): ProcessInfo | null {
  if (process.platform !== "linux" || !Number.isInteger(pid) || pid <= 0) return null
  let stat: string
  try {
    stat = readFileSync(`/proc/${pid}/stat`, "utf8")
  } catch {
    return null
  }
  const openParen = stat.indexOf("(")
  const closeParen = stat.lastIndexOf(")")
  if (openParen < 0 || closeParen <= openParen) return null
  const comm = stat.slice(openParen + 1, closeParen)
  const fields = stat.slice(closeParen + 2).split(" ")
  const ppid = Number(fields[1])
  if (!Number.isInteger(ppid) || ppid < 0) return null

  let argv0: string | undefined
  try {
    const rawCmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8")
    const first = rawCmdline.split("\0")[0]
    if (first) argv0 = first
  } catch {
    // cmdline may be unreadable on restricted processes; comm alone still identifies most binaries.
  }

  return { pid, ppid, comm, ...(argv0 ? { argv0 } : {}) }
}

/** Lowercase executable names derived from argv[0] and /proc/<pid>/stat comm. */
function processNames(info: ProcessInfo): readonly string[] {
  const names: string[] = []
  if (info.argv0) {
    const base = basename(info.argv0).toLowerCase()
    if (base) names.push(base)
  }
  const comm = info.comm.trim().toLowerCase()
  if (comm && !names.includes(comm)) names.push(comm)
  return names
}

/**
 * Tell whether a process is the IDE host that owns MCP servers for `ide`.
 *
 * - `opencode`: the `opencode` server process (runs plugins in-process and spawns MCP servers).
 * - `claude-code`: the `claude` CLI binary (both standalone CLI and Claude Desktop's child `claude`).
 * - `antigravity`: `agy` (Antigravity CLI) or `language_server` (Antigravity Desktop's host).
 * - `codex`: the `codex` binary (both standalone CLI and ChatGPT Desktop's `codex app-server`).
 */
export function matchesIdeProcess(ide: AgenticIde, info: ProcessInfo): boolean {
  const names = processNames(info)
  switch (ide) {
    case "opencode":
      return names.some((name) => name === "opencode")
    case "claude-code":
      return names.some((name) => name === "claude")
    case "antigravity":
      return names.some((name) => name === "agy" || name === "language_server" || name.startsWith("language_server_"))
    case "codex":
      return names.some((name) => name === "codex")
  }
}

/**
 * Resolve the PID of the IDE process that owns the current session and its stdio MCP servers.
 *
 * Returns `undefined` when no matching IDE process exists in the ancestry (for example,
 * during isolated unit tests or when invoked outside an IDE).
 */
export function resolveIdePid(ide: AgenticIde, deps: ResolveIdePidDeps = {}): number | undefined {
  const selfPid = deps.selfPid ?? process.pid
  const parentPid = deps.parentPid ?? process.ppid
  const readProcess = deps.readProcess ?? readLinuxProcess

  if (ide === "opencode") {
    const selfInfo = readProcess(selfPid)
    if (selfInfo && matchesIdeProcess(ide, selfInfo)) return selfInfo.pid
  }

  const visited = new Set<number>([selfPid])
  let cursor = parentPid
  for (let hop = 0; hop < MAX_ANCESTOR_HOPS; hop += 1) {
    if (!Number.isInteger(cursor) || cursor <= 1 || visited.has(cursor)) break
    visited.add(cursor)
    const info = readProcess(cursor)
    if (!info) break
    if (matchesIdeProcess(ide, info)) return info.pid
    cursor = info.ppid
  }

  return undefined
}
