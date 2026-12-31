import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { test } from "node:test"
import { cleanupLandedWorktree } from "../src/tools/session-worktree/cleanup-landed-worktree.js"
import {
  declaresDiscipline,
  sessionSlug,
  worktreeNameFor,
} from "../src/tools/session-worktree/discipline.js"
import { setupSessionWorktree } from "../src/tools/session-worktree/setup-session-worktree.js"
import {
  availableWorktreeName,
  findLandedWorktree,
  removeLandedWorktree,
} from "../src/tools/session-worktree/cleanup.js"
import { branchNameFor, chooseBase, createStrategy, sanitizeRef } from "../src/tools/session-worktree/strategy.js"
import type { SessionWorktreePort } from "../src/tools/session-worktree/port.js"

/** An event of the bus of the IDE. */
interface RawEvent {
  readonly type: string
  readonly data?: unknown
  readonly id?: string
}

/** The calls the port of the discipline recorded. */
interface PortCalls {
  sessionGet: string[]
  sessionMove: { sessionId: string; directory: string }[]
  sessionTell: { sessionId: string; text: string }[]
  registerStrategy: string[]
  refreshProject: string[]
}

/** A repository that declares the discipline of the worktree. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "session-worktree-discipline-"))
  execFileSync("git", ["init", "-q", "-b", "main", dir])
  execFileSync("git", ["-C", dir, "config", "user.email", "discipline@localhost"])
  execFileSync("git", ["-C", dir, "config", "user.name", "Discipline"])
  // The fixture is a repository of its own: the hooks of this machine do not belong to it.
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
  events?: RawEvent[]
}) {
  const calls: PortCalls = {
    sessionGet: [],
    sessionMove: [],
    sessionTell: [],
    registerStrategy: [],
    refreshProject: [],
  }
  let current = options.location
  const port: SessionWorktreePort = {
    canonicalDirectory: options.canonicalDirectory,
    moveHint: "Move this session into it (`opencode.session.move`).",
    async sessionGet(sessionId) {
      calls.sessionGet.push(sessionId)
      return { projectId: current?.projectId ?? "prj_1", directory: current?.directory }
    },
    async sessionMove(sessionId, directory) {
      calls.sessionMove.push({ sessionId, directory })
      current = { projectId: current?.projectId ?? "prj_1", directory }
    },
    async sessionTell(sessionId, text) {
      calls.sessionTell.push({ sessionId, text })
    },
    async registerStrategy(strategy) {
      calls.registerStrategy.push(strategy.id)
    },
    async refreshProject(projectId) {
      calls.refreshProject.push(projectId)
    },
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




test("WF-HRN-01: the strategy of the discipline creates a worktree with a branch of its own", async () => {
  const repo = makeRepo()
  const directory = join(dirname(repo), `${basename(repo)}.ses_1`)
  try {
    const strategy = createStrategy()
    const created = await strategy.create(
      { sourceDirectory: repo, directory },
      { signal: new AbortController().signal },
    )

    strictEqual(created.directory, directory)
    const branch = execFileSync("git", ["-C", directory, "symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
    }).trim()
    strictEqual(branch, "session/ses_1", "the worktree sits on a branch the landing can land")
  } finally {
    removeTree(repo)
    removeTree(directory)
  }
})

test("the branch of a worktree follows the name of its directory", () => {
  strictEqual(branchNameFor("/home/dev/project", "/home/dev/project/.worktrees/abc"), "session/abc")
  strictEqual(branchNameFor("/home/dev/project", "/home/dev/project.abc"), "session/abc")
  strictEqual(branchNameFor("/home/dev/project", "/home/dev/other"), "worktree/other")
  strictEqual(sanitizeRef("a name with spaces"), "a-name-with-spaces")
  strictEqual(sanitizeRef("a..b"), "a.b")
  strictEqual(sessionSlug("ses_abc123"), "abc123")
  strictEqual(worktreeNameFor("/home/dev/project", "ses_abc123"), "project.abc123")
})

test("the base of a worktree is the default branch of the remote", () => {
  const repo = makeRepo()
  const remote = join(dirname(repo), "remote.git")
  try {
    execFileSync("git", ["init", "--bare", "-q", remote])
    execFileSync("git", ["-C", repo, "remote", "add", "origin", remote])
    execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"])
    execFileSync("git", ["-C", repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"])

    const chosen = chooseBase(repo)

    strictEqual(chosen.base, "origin/main", "the fetched default branch is the base")
    strictEqual(chosen.noTrack, true, "the branch of the session does not track the remote branch")
  } finally {
    removeTree(repo)
    removeTree(remote)
  }
})

test("the name of a worktree avoids the name that is taken", () => {
  const repo = makeRepo()
  try {
    strictEqual(availableWorktreeName(repo, "taken", branchNameFor), "taken")
    mkdirSync(join(dirname(repo), "taken"), { recursive: true })
    strictEqual(availableWorktreeName(repo, "taken", branchNameFor), "taken-2")
  } finally {
    removeTree(repo)
    removeTree(join(dirname(repo), "taken"))
  }
})

test("a worktree whose branch has landed is found and removed", () => {
  const repo = makeRepo()
  const directory = join(dirname(repo), `${basename(repo)}.landed`)
  try {
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "session/landed", directory])
    const head = execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    execFileSync("git", ["-C", repo, "update-ref", "refs/remotes/origin/main", head])
    execFileSync("git", ["-C", repo, "update-ref", `refs/landed/session/landed/${Math.floor(Date.now() / 1000)}`, head])

    const landed = findLandedWorktree(directory)
    ok(landed, "the landed worktree is found")
    strictEqual(landed.branch, "session/landed")
    strictEqual(landed.primary, repo)

    const outcome = removeLandedWorktree(landed)
    strictEqual(outcome.removedWorktree, true, "the worktree is removed")
    strictEqual(outcome.deletedBranch, true, "the branch of the session is deleted")
    strictEqual(existsSync(directory), false, "the worktree is gone")
    const branches = execFileSync("git", ["-C", repo, "branch", "--list", "session/landed"], {
      encoding: "utf8",
    })
    strictEqual(branches.trim(), "", "the branch is gone")
  } finally {
    removeTree(repo)
    removeTree(directory)
  }
})

test("the cleanup moves the session back to the primary checkout and removes the worktree", async () => {
  const repo = makeRepo()
  const directory = join(dirname(repo), `${basename(repo)}.landed`)
  try {
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "session/landed", directory])
    const head = execFileSync("git", ["-C", directory, "rev-parse", "HEAD"], { encoding: "utf8" }).trim()
    const mark = "refs/landed/session/landed/" + new Date().toISOString().replace(/[:.]/g, "-")
    execFileSync("git", ["-C", repo, "update-ref", mark, head])

    const { port, calls } = makePort({
      canonicalDirectory: repo,
      location: { projectId: "prj_1", directory },
    })

    await cleanupLandedWorktree(port, "ses_landed")

    strictEqual(calls.sessionMove.length, 1, "the session goes back to the primary checkout")
    strictEqual(calls.sessionMove[0].directory, repo)
    strictEqual(existsSync(directory), false, "the worktree of the landed session is removed")
    strictEqual(execFileSync("git", ["-C", repo, "for-each-ref", mark], { encoding: "utf8" }), "")
  } finally {
    removeTree(repo)
    removeTree(directory)
  }
})

test("the setup of the discipline registers the strategy of the worktree", async () => {
  const repo = makeRepo()
  try {
    const { port, calls } = makePort({ canonicalDirectory: repo })
    const setup = setupSessionWorktree(port)
    await setup.ready

    deepStrictEqual(calls.registerStrategy, ["harness-git-branch"], "the strategy is registered")
    setup.close()
  } finally {
    removeTree(repo)
  }
})

test("a repository without the marker is left alone", () => {
  const repo = makeRepo()
  try {
    rmSync(join(repo, ".rattorney", "worktree.json"))
    strictEqual(declaresDiscipline(repo), false, "the repository does not declare the discipline")
  } finally {
    removeTree(repo)
  }
})

test("registration finishes while the idle event stream is open", { timeout: 3000 }, async () => {
  const repo = makeRepo()
  const { port } = makePort({ canonicalDirectory: repo })
  const setup = setupSessionWorktree({
    ...port,
    async *subscribe(signal) {
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }))
    },
  })
  try {
    await setup.ready
  } finally {
    setup.close()
    removeTree(repo)
  }
})
