/**
 * Generalized, config-driven `git push` guard tool for agentic IDE sessions.
 *
 * Inspects shell tool calls on `tool.before` across every IDE adapter and refuses direct
 * `git push` invocations targeting configured remote hostnames or repository path prefixes,
 * steering the agent to an out-of-band human approval workflow (for example a local
 * pigeonhold channel extension). Contains zero organization-specific defaults.
 */
import { execFileSync } from "node:child_process"
import { basename, posix as posixPath } from "node:path"
import type { Action } from "../actions.js"
import { normalizeWslPath } from "../adapters/wsl-paths.js"
import type { Event, ToolBeforeEvent } from "../events.js"
import { innerCommands, readShellText, type ShellText } from "../shell-command/read-shell-text.js"
import { shellWords, splitShellCommands } from "../shell-command/split-shell-parts.js"
import { takeRedirections } from "../shell-command/take-redirections.js"
import { isShellTool, shellCommandOf } from "../tool-names.js"
import type { Tool } from "../tool.js"

/** Details of one matched `git push` invocation that triggered the guard. */
export interface MatchedGitPush {
  /** Resolved POSIX repository directory when known (empty when invoked without cwd). */
  readonly repoDir: string
  /** Remote argument passed to `git push` (defaults to `"origin"`). */
  readonly remote: string
  /** Resolved remote URL when determined from arguments or `git remote get-url`. */
  readonly remoteUrl?: string
  /** Extracted remote hostname (lowercase) when known. */
  readonly remoteHost?: string
  /** Whether the match came from a remote host rule, a repo path prefix rule, or both. */
  readonly matchedBy: "remote-host" | "repo-prefix" | "both"
}

/** Configuration for a personal or workspace `git push` guard tool. */
export interface GitPushGuardOptions {
  /** Tool id reported to the IDE adapter (default `"git-push-guard"`). */
  readonly id?: string
  /** Lowercase remote hostnames whose pushes are refused (for example `["git.example.org"]`). */
  readonly matchRemoteHosts?: readonly string[]
  /** Repository path prefixes (POSIX or Windows) whose pushes are refused. */
  readonly matchRepoPrefixes?: readonly string[]
  /** Actionable refusal text shown to the agent when a push is blocked. */
  readonly refusalMessage: string | ((match: MatchedGitPush) => string)
  /** Optional remote URL lookup override for hermetic unit tests. */
  readonly resolveRemoteUrl?: (repoDir: string, remoteName: string) => string | undefined
  /** Optional platform override for path normalization tests. */
  readonly platform?: NodeJS.Platform
}

const GIT_VALUE_FLAGS = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
])

const PUSH_VALUE_FLAGS = new Set([
  "--repo",
  "--receive-pack",
  "--exec",
  "-o",
  "--push-option",
  "--signed",
  "--force-with-lease",
  "--recurse-submodules",
])

const SHELL_WRAPPERS = new Set(["bash", "sh", "zsh", "dash", "pwsh", "powershell", "powershell.exe", "cmd", "cmd.exe"])
const CD_COMMANDS = new Set(["cd", "pushd", "set-location", "sl", "chdir", "push-location"])
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/

/** Extract lowercase hostname from SCP-like (`git@host:org/repo`) or URL (`https://host/org/repo`) git remotes. */
export function extractGitRemoteHost(remoteUrl: string): string | undefined {
  const trimmed = remoteUrl.trim()
  if (!trimmed) return undefined
  const schemeMatch = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]+@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(trimmed)
  if (schemeMatch) {
    const host = schemeMatch[1]!.replace(/^\[|\]$/g, "").toLowerCase()
    return host || undefined
  }
  const scpMatch = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):/.exec(trimmed)
  if (scpMatch) {
    const host = scpMatch[1]!.toLowerCase()
    // Exclude Windows drive letters like `C:\repo`
    if (host.length === 1) return undefined
    return host
  }
  return undefined
}

function normalizePath(raw: string, platform: NodeJS.Platform): string {
  const normalized = normalizeWslPath(raw.trim(), platform).replaceAll("\\", "/")
  if (!normalized) return ""
  const clean = posixPath.normalize(normalized)
  return clean.length > 1 ? clean.replace(/\/+$/, "") : clean
}

function joinDir(base: string, target: string, platform: NodeJS.Platform): string {
  const normTarget = normalizePath(target, platform)
  if (!normTarget) return base
  if (normTarget.startsWith("/")) return normTarget
  if (!base) return normTarget
  return normalizePath(posixPath.join(base, normTarget), platform)
}

function matchesPrefix(repoDir: string, normalizedPrefixes: readonly string[]): boolean {
  if (!repoDir || normalizedPrefixes.length === 0) return false
  const lowerRepo = repoDir.toLowerCase()
  for (const prefix of normalizedPrefixes) {
    const lowerPrefix = prefix.toLowerCase()
    if (lowerRepo === lowerPrefix || lowerRepo.startsWith(`${lowerPrefix}/`)) return true
    // Support trailing-hyphen or trailing-underscore naming prefixes such as `/mnt/c/git/acme-` or `/mnt/c/git/app_`
    if ((lowerPrefix.endsWith("-") || lowerPrefix.endsWith("_")) && lowerRepo.startsWith(lowerPrefix)) return true
  }
  return false
}

function defaultResolveRemoteUrl(repoDir: string, remoteName: string): string | undefined {
  if (!repoDir || !remoteName || remoteName.startsWith("-")) return undefined
  try {
    const out = execFileSync("git", ["-C", repoDir, "remote", "get-url", remoteName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim()
    return out || undefined
  } catch {
    return undefined
  }
}

/** Unwrap leading `env`, `sudo`, `command`, `nohup`, or `wsl` prefixes before inspecting a command. */
function stripCommandPrefixes(words: readonly string[]): readonly string[] {
  let i = 0
  while (i < words.length) {
    const w = words[i]!
    const base = basename(w.replaceAll("\\", "/")).toLowerCase()
    if (ENV_ASSIGN.test(w)) {
      i += 1
      continue
    }
    if (base === "env" || base === "command" || base === "nohup" || base === "sudo" || base === "time") {
      i += 1
      while (i < words.length && (words[i]!.startsWith("-") || ENV_ASSIGN.test(words[i]!))) i += 1
      continue
    }
    if (base === "wsl" || base === "wsl.exe") {
      i += 1
      while (i < words.length) {
        const cur = words[i]!
        if (cur === "--") {
          i += 1
          break
        }
        if (cur === "-d" || cur === "--distribution" || cur === "-u" || cur === "--user" || cur === "--cd") {
          i += 2
          continue
        }
        if (cur.startsWith("-")) {
          i += 1
          continue
        }
        break
      }
      continue
    }
    break
  }
  return words.slice(i)
}

/** Extract nested command payload when a shell wrapper like `bash -ic '...'` or `pwsh -c '...'` is invoked. */
function extractNestedShellCommand(words: readonly string[]): string | undefined {
  if (words.length < 3) return undefined
  const base = basename(words[0]!.replaceAll("\\", "/")).toLowerCase()
  if (!SHELL_WRAPPERS.has(base)) return undefined
  for (let i = 1; i < words.length - 1; i += 1) {
    const flag = words[i]!.toLowerCase()
    if (
      flag === "-c" ||
      flag === "-ic" ||
      flag === "-lc" ||
      flag === "-command" ||
      flag === "/c" ||
      (/^-[a-z]*c[a-z]*$/.test(flag) && !flag.startsWith("--"))
    ) {
      return words[i + 1]
    }
  }
  return undefined
}

function extractCdTarget(words: readonly string[]): string | undefined {
  if (words.length < 2) return undefined
  const cmd = words[0]!.toLowerCase()
  if (!CD_COMMANDS.has(cmd)) return undefined
  for (let i = 1; i < words.length; i += 1) {
    const arg = words[i]!
    const lower = arg.toLowerCase()
    if (lower === "-path" || lower === "-literalpath") {
      return words[i + 1]
    }
    if (arg === "--") return words[i + 1]
    if (arg.startsWith("-")) continue
    return arg
  }
  return undefined
}

interface ParsedGitPush {
  readonly repoDir: string
  readonly remote: string
}

function parseGitPushInvocation(
  words: readonly string[],
  currentCwd: string,
  platform: NodeJS.Platform,
): ParsedGitPush | undefined {
  if (words.length < 2) return undefined
  const exe = basename(words[0]!.replaceAll("\\", "/")).toLowerCase()
  if (exe !== "git" && exe !== "git.exe") return undefined

  let repoDir = currentCwd
  let i = 1
  while (i < words.length) {
    const arg = words[i]!
    if (arg === "-C" && i + 1 < words.length) {
      repoDir = joinDir(repoDir, words[i + 1]!, platform)
      i += 2
      continue
    }
    if (arg.startsWith("--git-dir=")) {
      repoDir = joinDir(repoDir, arg.slice("--git-dir=".length).replace(/\/\.git\/?$/, ""), platform)
      i += 1
      continue
    }
    if (arg === "--git-dir" && i + 1 < words.length) {
      repoDir = joinDir(repoDir, words[i + 1]!.replace(/[\\/]\.git[\\/]?$/, ""), platform)
      i += 2
      continue
    }
    if (GIT_VALUE_FLAGS.has(arg) && i + 1 < words.length) {
      i += 2
      continue
    }
    if (arg.startsWith("-")) {
      i += 1
      continue
    }
    break
  }

  if (i >= words.length || words[i] !== "push") return undefined
  let remote = "origin"
  for (let j = i + 1; j < words.length; j += 1) {
    const arg = words[j]!
    if (arg === "--") break
    if (arg.startsWith("--repo=")) {
      remote = arg.slice("--repo=".length)
      break
    }
    if (arg === "--repo" && j + 1 < words.length) {
      remote = words[j + 1]!
      break
    }
    if (PUSH_VALUE_FLAGS.has(arg) && j + 1 < words.length) {
      j += 1
      continue
    }
    if (arg.startsWith("-")) continue
    remote = arg
    break
  }
  return { repoDir, remote }
}

function collectFromRawText(
  text: string,
  initialCwd: string,
  platform: NodeJS.Platform,
  depth: number,
): { readonly pushes: ParsedGitPush[]; readonly finalCwd: string } {
  const pushes: ParsedGitPush[] = []
  let currentCwd = initialCwd
  for (const rawCommand of splitShellCommands(text)) {
    const command = takeRedirections(rawCommand)?.command ?? rawCommand
    const words = stripCommandPrefixes(shellWords(command))
    if (words.length === 0) continue

    const cdTarget = extractCdTarget(words)
    if (cdTarget !== undefined) {
      currentCwd = joinDir(currentCwd, cdTarget, platform)
      continue
    }

    const nested = extractNestedShellCommand(words)
    if (nested !== undefined) {
      pushes.push(...collectGitPushes(nested, currentCwd, platform, depth + 1))
      continue
    }

    const push = parseGitPushInvocation(words, currentCwd, platform)
    if (push) pushes.push(push)
  }
  return { pushes, finalCwd: currentCwd }
}

function collectFromShellText(
  shellText: ShellText,
  initialCwd: string,
  platform: NodeJS.Platform,
  depth: number,
): ParsedGitPush[] {
  if (depth > 4) return []
  const { pushes, finalCwd } = collectFromRawText(shellText.text, initialCwd, platform, depth)
  for (const sub of innerCommands(shellText)) {
    pushes.push(...collectFromShellText(sub, finalCwd, platform, depth + 1))
  }
  return pushes
}

function collectGitPushes(
  commandText: string,
  initialCwd: string,
  platform: NodeJS.Platform,
  depth = 0,
): ParsedGitPush[] {
  if (!commandText.trim() || depth > 4) return []
  const shellText = readShellText(commandText)
  if (!shellText) {
    return collectFromRawText(commandText, initialCwd, platform, depth).pushes
  }
  return collectFromShellText(shellText, initialCwd, platform, depth)
}

/** Create a config-driven `ide-adapter` `Tool` that refuses matching `git push` commands on `tool.before`. */
export function createGitPushGuardTool(options: GitPushGuardOptions): Tool {
  const platform = options.platform ?? process.platform
  const id = options.id?.trim() || "git-push-guard"
  const hostSet = new Set((options.matchRemoteHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean))
  const prefixes = (options.matchRepoPrefixes ?? []).map((p) => normalizePath(p, platform)).filter(Boolean)
  const resolveUrl = options.resolveRemoteUrl ?? defaultResolveRemoteUrl

  return {
    id,
    handle(event: Event): readonly Action[] {
      if (event.kind !== "tool.before") return []
      return inspectToolBefore(event, { hostSet, prefixes, resolveUrl, platform, refusalMessage: options.refusalMessage })
    },
  }
}

function inspectToolBefore(
  event: ToolBeforeEvent,
  cfg: {
    readonly hostSet: ReadonlySet<string>
    readonly prefixes: readonly string[]
    readonly resolveUrl: (repoDir: string, remoteName: string) => string | undefined
    readonly platform: NodeJS.Platform
    readonly refusalMessage: string | ((match: MatchedGitPush) => string)
  },
): readonly Action[] {
  if (!isShellTool(event.tool)) return []
  const command = event.command ?? (event.input ? shellCommandOf(event.input) : "")
  if (!command.trim()) return []
  const initialCwd = event.cwd ? normalizePath(event.cwd, cfg.platform) : ""
  const pushes = collectGitPushes(command, initialCwd, cfg.platform)

  for (const push of pushes) {
    const explicitHost = extractGitRemoteHost(push.remote)
    const remoteUrl = explicitHost ? push.remote : cfg.resolveUrl(push.repoDir, push.remote)
    const remoteHost = explicitHost ?? (remoteUrl ? extractGitRemoteHost(remoteUrl) : undefined)
    const hostHit = remoteHost !== undefined && cfg.hostSet.has(remoteHost)
    const prefixHit = matchesPrefix(push.repoDir, cfg.prefixes)
    if (!hostHit && !prefixHit) continue

    const match: MatchedGitPush = {
      repoDir: push.repoDir,
      remote: push.remote,
      ...(remoteUrl === undefined ? {} : { remoteUrl }),
      ...(remoteHost === undefined ? {} : { remoteHost }),
      matchedBy: hostHit && prefixHit ? "both" : hostHit ? "remote-host" : "repo-prefix",
    }
    const reason = typeof cfg.refusalMessage === "function" ? cfg.refusalMessage(match) : cfg.refusalMessage
    return [{ kind: "refuse", reason }]
  }
  return []
}
