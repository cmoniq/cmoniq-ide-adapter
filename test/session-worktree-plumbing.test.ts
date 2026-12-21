import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"
import { setupSessionWorktree } from "../src/tools/session-worktree/setup-session-worktree.js"
import { findUntouchedSessionWorktree } from "../src/tools/session-worktree/cleanup.js"
import { gitEnvironment } from "../src/tools/session-worktree/git.js"
import { parseWorktreeList } from "../src/tools/session-worktree/strategy.js"
import type { SessionWorktreePort } from "../src/tools/session-worktree/port.js"

/** A repository that declares the discipline of the worktree. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "session-worktree-plumbing-"))
  execFileSync("git", ["init", "-q", "-b", "main", dir])
  execFileSync("git", ["-C", dir, "config", "user.email", "plumbing@localhost"])
  execFileSync("git", ["-C", dir, "config", "user.name", "Plumbing"])
  execFileSync("git", ["-C", dir, "config", "core.hooksPath", "/dev/null"])
  writeFileSync(join(dir, "README.md"), "the repository\n", "utf8")
  execFileSync("git", ["-C", dir, "add", "."])
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", "the first commit"])
  mkdirSync(join(dir, ".rattorney"), { recursive: true })
  writeFileSync(join(dir, ".rattorney", "worktree.json"), "{}\n", "utf8")
  return dir
}

/**
 * Remove a fixture.
 *
 * Git writes its objects read-only, so the tree is made writable before it is removed -
 * otherwise the fixture stays in the temporary folder of the machine.
 */
function removeTree(dir: string): void {
  if (!existsSync(dir)) return
  execFileSync("chmod", ["-R", "u+w", dir])
  rmSync(dir, { recursive: true, force: true })
}

/** The port of the discipline, with the calls it records. */
function makePort(options: {
  canonicalDirectory: string
  location?: { projectId?: string; directory?: string }
  events?: { type: string; data?: unknown }[]
}) {
  const calls = {
    sessionMove: [] as { sessionId: string; directory: string }[],
    registerStrategy: [] as string[],
  }
  let current = options.location
  const port: SessionWorktreePort = {
    canonicalDirectory: options.canonicalDirectory,
    moveHint: "Move this session into it (`opencode.session.move`).",
    async sessionGet(sessionId) {
      return { projectId: current?.projectId ?? "prj_1", directory: current?.directory }
    },
    async sessionMove(sessionId, directory) {
      calls.sessionMove.push({ sessionId, directory })
      current = { projectId: current?.projectId ?? "prj_1", directory }
    },
    async sessionTell() {},
    async registerStrategy(strategy) {
      calls.registerStrategy.push(strategy.id)
    },
    async refreshProject() {},
    subscribe(signal) {
      return (async function* () {
        for (const event of options.events ?? []) {
          if (signal.aborted) return
          yield event
        }
      })()
    },
  }
  return { port, calls }
}

test("the git of the discipline never inherits the repository of another one", () => {
  const env = gitEnvironment()
  strictEqual(env.GIT_DIR, undefined, "the directory of the command decides where it runs")
  strictEqual(env.GIT_WORK_TREE, undefined)
  strictEqual(env.GIT_INDEX_FILE, undefined)
  ok(env.PATH !== undefined, "the machine keeps its configuration")
})

test("the worktrees of a repository are read from the porcelain format", () => {
  const entries = parseWorktreeList(
    [
      "worktree /home/dev/project",
      "HEAD abcdef",
      "branch refs/heads/main",
      "",
      "worktree /home/dev/project.ses_1",
      "HEAD 123456",
      "branch refs/heads/session/ses_1",
      "",
    ].join("\n"),
  )

  strictEqual(entries.length, 2)
  strictEqual(entries[0].directory, "/home/dev/project")
  strictEqual(entries[0].type, "root")
  strictEqual(entries[1].directory, "/home/dev/project.ses_1")
  strictEqual(entries[1].type, "worktree")
})

test("a worktree of a session that never worked is found", () => {
  const repo = makeRepo()
  const directory = join(dirname(repo), `${basename(repo)}.untouched`)
  try {
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "session/untouched", directory])

    const untouched = findUntouchedSessionWorktree(directory)
    ok(untouched, "the worktree of a session that never worked is found")
    strictEqual(untouched.branch, "session/untouched")
    strictEqual(untouched.primary, repo)
  } finally {
    removeTree(repo)
    removeTree(directory)
  }
})


test("the setup of the discipline removes the worktree when the turn of the session ends", async () => {
  const repo = makeRepo()
  const directory = join(dirname(repo), `${basename(repo)}.landed`)
  try {
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "session/landed", directory])
    const head = execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    execFileSync("git", ["-C", repo, "update-ref", "refs/remotes/origin/main", head])
    execFileSync("git", ["-C", repo, "update-ref", `refs/landed/session/landed/${Math.floor(Date.now() / 1000)}`, head])

    const { port, calls } = makePort({
      canonicalDirectory: repo,
      location: { projectId: "prj_1", directory },
      events: [{ type: "session.idle", data: { sessionID: "ses_landed" } }],
    })
    const setup = setupSessionWorktree(port)
    await setup.ready

    for (let attempt = 0; attempt < 100 && existsSync(directory); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    strictEqual(existsSync(directory), false, "the worktree of the landed session is removed")
    strictEqual(calls.sessionMove.length, 1, "the session goes back to the primary checkout")
    strictEqual(calls.sessionMove[0].directory, repo)
    setup.close()
  } finally {
    removeTree(repo)
    removeTree(directory)
  }
})
