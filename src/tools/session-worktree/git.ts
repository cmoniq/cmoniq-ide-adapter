/**
 * The git plumbing the worktree of a session needs.
 *
 * Every command runs with `git -C <directory>`, so the paths resolve from the checkout the
 * session works in and never from a hard-coded place.
 */

import { execFileSync } from "node:child_process"

/**
 * The variables that tell git which repository to act on.
 *
 * Git reads them before it looks at the directory it was given: a `GIT_DIR` in the
 * environment wins over `-C <directory>`. Git itself sets them for every hook it runs, so a
 * command that inherits them acts on the repository of the hook - not on the checkout it was
 * told to work in. The plumbing therefore clears them: the directory it passes is the only
 * thing that decides where a command runs.
 */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_CEILING_DIRECTORIES",
]

/**
 * The environment a git command of the discipline runs in.
 *
 * The variables that name a repository are taken out; everything else - the configuration of
 * the machine, the hooks it installs - stays, because the bootstrap of a worktree belongs to
 * the repository the command runs in.
 */
export function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of REPOSITORY_VARIABLES) delete env[name]
  return env
}

/** The options of a git command. */
export interface GitOptions {
  /** The time the command may take; without it the command may take as long as it wants. */
  readonly timeoutMs?: number
  /** The variables the command needs beside the ones of the machine. */
  readonly env?: Record<string, string>
}

/**
 * Run a git command in a directory and return what it printed.
 *
 * The error of git travels with the exception, so a caller can read what went wrong
 * without running the command a second time.
 */
export function git(cwd: string, args: string[], options: GitOptions = {}): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...gitEnvironment(), ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs,
  })
}

/**
 * Run a git command and report whether it succeeded.
 *
 * The question is "does this checkout have this property", so the output of git does not
 * matter - only whether it ran.
 */
export function gitSucceeds(cwd: string, args: string[], options: GitOptions = {}): boolean {
  try {
    git(cwd, args, options)
    return true
  } catch {
    return false
  }
}

/** The git directory of the checkout - per checkout: `.git/` or `.git/worktrees/<name>/`. */
export function gitDir(cwd: string): string {
  return git(cwd, ["rev-parse", "--absolute-git-dir"]).trim()
}

/** The common git directory of the repository - the same for every worktree of it. */
export function gitCommonDir(cwd: string): string {
  try {
    const common = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim()
    if (common) return common
  } catch {
    // Older git versions do not know `--path-format`; the plain answer is relative to the
    // checkout, which the caller's comparison of the two directories tolerates.
  }
  return gitDir(cwd)
}

/** The root of the checkout the directory belongs to. */
export function gitRoot(cwd: string): string {
  return git(cwd, ["rev-parse", "--show-toplevel"]).trim()
}

/**
 * Whether the checkout is the primary checkout of its repository.
 *
 * The primary checkout and a linked worktree differ in one thing that matters: the git
 * directory of the primary is the common directory of the repository, and the git directory
 * of a worktree is a directory of its own under it. That difference is what makes the index,
 * the bytes of the files and the approval token of the checkout its own.
 */
export function isPrimaryCheckout(cwd: string): boolean {
  return gitDir(cwd) === gitCommonDir(cwd)
}
