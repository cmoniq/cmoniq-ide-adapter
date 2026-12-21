/**
 * The worktree strategy of the harness: a worktree with a branch of its own.
 *
 * The strategy that ships with OpenCode creates the worktree at the ref it is given and
 * leaves it on a detached HEAD. A detached worktree cannot be landed: the landing of this
 * repository (`rattorney land`) needs a branch, because it squashes the branch, rebases
 * it and fast-forwards the target with it. This strategy therefore creates the branch and the
 * worktree together, and the worktree of a session is landable from the start.
 *
 * The branch name follows from the name of the worktree directory, which the caller chooses:
 * the directory `<project>.<slug>` becomes the branch `session/<slug>`, and any other name
 * becomes `worktree/<name>`. The rule needs no state - the name of the directory is enough.
 */

import { basename, dirname } from "node:path"
import { WORKTREES_DIR } from "./discipline.js"
import { git, gitCommonDir, gitSucceeds } from "./git.js"
import { writeSessionWorktreeLog } from "./log.js"

/** The time a fetch of the default branch may take: a session waits, it does not hang. */
const DEFAULT_FETCH_TIMEOUT_MS = 10_000

/**
 * The time a fetch may take.
 *
 * The default is a value of the harness; the environment may shorten it, so a test can
 * prove the fallback without waiting for the limit.
 */
function fetchTimeoutMs(): number {
  const raw = process.env.SESSION_WORKTREE_FETCH_TIMEOUT_MS
  const parsed = Number(raw)
  if (raw && Number.isFinite(parsed) && parsed > 0) return parsed
  return DEFAULT_FETCH_TIMEOUT_MS
}

/** The id of the strategy - the server records it with every worktree it knows. */
export const WORKTREE_STRATEGY_ID = "harness-git-branch"

/** The shape of the strategy the plugin context expects (the type lives in the plugin package). */
export interface WorktreeStrategy {
  readonly id: string
  readonly create: (
    input: { sourceDirectory: string; directory: string; branch?: string },
    context: { readonly signal: AbortSignal },
  ) => Promise<{ readonly directory: string }>
  readonly remove: (
    input: { directory: string; force: boolean },
    context: { readonly signal: AbortSignal },
  ) => Promise<void>
  readonly list: (
    sourceDirectory: string,
    context: { readonly signal: AbortSignal },
  ) => Promise<readonly { readonly directory: string; readonly type: "root" | "worktree" }[]>
}

/**
 * The characters git refuses in the name of a ref, and the sequences it reads as a range.
 *
 * A name that carries one of them is not a branch name but a mistake, and the worktree
 * would be created on a branch that nobody can land.
 */
const REF_FORBIDDEN = /[\s~^:?*[\]\\]/g

/**
 * Make a name fit for a branch: no forbidden character, no range, no trailing dot.
 *
 * The name of a session (`ses_<letters and digits>`) passes through unchanged; the name of a
 * worktree a human chose may not.
 */
export function sanitizeRef(name: string): string {
  const cleaned = name
    .replace(REF_FORBIDDEN, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/@\{/g, "-")
    .replace(/^[./]+/, "")
    .replace(/\.lock$/i, "")
    .replace(/[./]+$/, "")
  return cleaned || "session"
}

/**
 * The branch of a worktree, derived from the name of its directory.
 *
 * The directory `<project>.<slug>` is the convention of the harness: the slug of a session
 * becomes the branch `session/<slug>`. Any other name - the worktree of the dialog of
 * OpenCode, for instance - becomes `worktree/<name>`.
 */
export function branchNameFor(sourceDirectory: string, worktreeDirectory: string): string {
  const project = basename(sourceDirectory)
  const name = basename(worktreeDirectory)
  if (basename(dirname(worktreeDirectory)) === WORKTREES_DIR) {
    return `session/${sanitizeRef(name)}`
  }
  const prefix = `${project}.`
  if (name.startsWith(prefix) && name.length > prefix.length) {
    return `session/${sanitizeRef(name.slice(prefix.length))}`
  }
  return `worktree/${sanitizeRef(name)}`
}

/**
 * The environment a fetch runs in.
 *
 * The fetch must never ask: a session that waits for a password is a session that hangs.
 * An SSH command of the machine is kept - it may carry the settings of the machine.
 */
function fetchEnvironment(): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" }
  if (!process.env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
  return env
}

/**
 * The remote-tracking branch of the default branch of the remote.
 *
 * `refs/remotes/origin/HEAD` names it. The repository decides which branch is the default,
 * so the tool does not assume that it is main.
 */
function defaultRemoteBranch(source: string): string {
  let ref = ""
  try {
    ref = git(source, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]).trim()
  } catch {
    return ""
  }
  if (!ref.startsWith("refs/remotes/")) return ""
  const name = ref.slice("refs/remotes/".length)
  return name.includes("/") ? name : ""
}

/** The base a worktree is created from, and the reason it was chosen. */
export interface ChosenBase {
  /** The ref the worktree is created from. */
  readonly base: string
  /** Whether the branch of the worktree must not track the remote branch. */
  readonly noTrack: boolean
  /** Why this base was chosen - it goes into the log of the discipline. */
  readonly reason: string
}

/**
 * The base of a new worktree.
 *
 * The base of a session is the fetched default branch of the remote: a session that starts
 * from a split local main starts from the split. The branch is fetched first, with a limit
 * on the time and without a question. A fetch that fails never stops the creation - the
 * last known remote branch is the base then, and the HEAD of the repository when there is
 * no such branch.
 */
export function chooseBase(source: string, explicit?: string): ChosenBase {
  const asked = explicit?.trim()
  if (asked) return { base: asked, noTrack: false, reason: "the base was given" }

  const remoteBranch = defaultRemoteBranch(source)
  if (!remoteBranch) {
    return { base: "HEAD", noTrack: false, reason: "the remote names no default branch" }
  }
  const slash = remoteBranch.indexOf("/")
  const remote = remoteBranch.slice(0, slash)
  const branch = remoteBranch.slice(slash + 1)

  try {
    git(source, ["fetch", "--no-tags", remote, branch], {
      timeoutMs: fetchTimeoutMs(),
      env: fetchEnvironment(),
    })
    return { base: remoteBranch, noTrack: true, reason: `the fetched ${remoteBranch} is the base` }
  } catch {
    if (
      gitSucceeds(source, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]) &&
      gitSucceeds(source, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remoteBranch}`]) &&
      Number(git(source, ["rev-list", "--count", `refs/remotes/${remoteBranch}..refs/heads/${branch}`]).trim()) > 0
    ) {
      return {
        base: branch,
        noTrack: true,
        reason: `the fetch failed and local ${branch} holds unpushed commits ahead of ${remoteBranch}`,
      }
    }
    if (gitSucceeds(source, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remoteBranch}`])) {
      return {
        base: remoteBranch,
        noTrack: true,
        reason: `the fetch failed, the last known ${remoteBranch} is the base`,
      }
    }
    return { base: "HEAD", noTrack: false, reason: `the fetch failed and ${remoteBranch} is unknown` }
  }
}

/**
 * The repository a worktree belongs to.
 *
 * The common git directory is the one of the repository; the primary checkout is its root.
 * A worktree that is already gone cannot be asked, so the source of the last known
 * operation stands in for it.
 */
function repositoryOf(directory: string, fallback?: string): string {
  try {
    const common = gitCommonDir(directory)
    return dirname(common)
  } catch {
    if (fallback) return fallback
    throw new Error(`The worktree ${directory} is unknown: it is not a checkout of a repository any more.`)
  }
}

/**
 * Read the worktrees of a repository.
 *
 * The porcelain format prints one block per worktree, the blocks separated by an empty line;
 * the first block is the primary checkout of the repository.
 */
/** One worktree of a repository, with the branch the worktree is on. */
export interface WorktreeEntry {
  /** The directory of the worktree. */
  readonly directory: string
  /** The kind of the worktree: the checkout of the repository or a worktree linked to it. */
  readonly type: "root" | "worktree"
  /** The branch of the worktree, without the `refs/heads/` prefix. */
  readonly branch?: string
}

export function parseWorktreeList(output: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = []
  for (const block of output.split("\n\n")) {
    const lines = block.split("\n")
    const line = lines.find((l) => l.startsWith("worktree "))
    if (!line) continue
    const branchLine = lines.find((l) => l.startsWith("branch "))
    entries.push({
      directory: line.slice("worktree ".length).trim(),
      type: entries.length === 0 ? "root" : "worktree",
      ...(branchLine === undefined
        ? {}
        : { branch: branchLine.slice("branch ".length).trim().replace("refs/heads/", "") }),
    })
  }
  return entries
}

/**
 * The strategy of the harness.
 *
 * It keeps the source of the last operation, because the removal of a worktree names only
 * the directory - and a directory that is already gone cannot tell which repository it
 * belonged to.
 */
export function createStrategy(): WorktreeStrategy {
  let lastSource: string | undefined

  return {
    id: WORKTREE_STRATEGY_ID,

    async create(input) {
      const source = input.sourceDirectory
      lastSource = source
      // The branch of its own: the worktree is landable, and the landing refuses a detached HEAD.
      const branch = branchNameFor(source, input.directory)
      const chosen = chooseBase(source, input.branch)
      const args = ["worktree", "add"]
      // A worktree that starts from a remote branch must not track it: the branch of the
      // session is landed into main, not into the branch it was created from.
      if (chosen.noTrack) args.push("--no-track")
      args.push("-b", branch, input.directory, chosen.base)
      git(source, args)
      writeSessionWorktreeLog(`the worktree ${input.directory} was created from ${chosen.base}: ${chosen.reason}`)
      // The `post-checkout` hook of the repository bootstraps the worktree on the way.
      return { directory: input.directory }
    },

    async remove(input) {
      const repository = repositoryOf(input.directory, lastSource)
      const args = ["worktree", "remove"]
      if (input.force) args.push("--force")
      args.push(input.directory)
      git(repository, args)
    },

    async list(sourceDirectory) {
      lastSource = sourceDirectory
      return parseWorktreeList(git(sourceDirectory, ["worktree", "list", "--porcelain"]))
    },
  }
}
