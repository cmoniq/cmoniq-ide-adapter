import { deepStrictEqual, equal } from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"

import { createCodexAdapter } from "../src/adapters/codex.js"
import {
  changedPathsOfToolCall,
  rememberWorktreeState,
} from "../src/changed-paths/changed-paths-tracker.js"
import {
  sessionBranch,
  worktreeOfSession,
} from "../src/changed-paths/session-worktree.js"
import { changedPathsBetween, readWorktreeState } from "../src/changed-paths/worktree-state.js"
import { runHook } from "../src/runner.js"

const roots: string[] = []

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** Run git in a directory and return its output. */
function git(directory: string, args: string[]): string {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" })
}

/** A repository with a worktree of a session, and a state directory of its own. */
interface Fixture {
  /** The checkout of the repository. */
  readonly repository: string
  /** The worktree of the session. */
  readonly worktree: string
  /** The environment that keeps the snapshots of the changed paths in the fixture. */
  readonly env: NodeJS.ProcessEnv
}

function createFixture(sessionId: string): Fixture {
  const root = mkdtempSync(join(tmpdir(), "ide-adapter-changed-paths-"))
  roots.push(root)
  const repository = join(root, "repository")
  const worktree = join(root, "worktree")
  const state = join(root, "state")
  mkdirSync(repository)
  mkdirSync(state)
  git(repository, ["init", "-q", "-b", "main"])
  // The hooks of the machine belong to the repository of the developer, not to the fixture.
  mkdirSync(join(root, "hooks"))
  git(repository, ["config", "core.hooksPath", join(root, "hooks")])
  git(repository, ["config", "user.email", "test@localhost"])
  git(repository, ["config", "user.name", "Test"])
  mkdirSync(join(repository, ".rattorney"))
  writeFileSync(join(repository, ".rattorney", "worktree.json"), "{}\n")
  writeFileSync(join(repository, "tracked.txt"), "one\n")
  writeFileSync(join(repository, "removed.txt"), "one\n")
  writeFileSync(join(repository, ".gitignore"), "ignored.txt\n")
  git(repository, ["add", "-A"])
  git(repository, ["commit", "-q", "-m", "first"])
  git(repository, ["worktree", "add", "-q", "-b", sessionBranch(sessionId), worktree])
  return { repository, worktree, env: { XDG_STATE_HOME: state } }
}

test("the worktree of the session is the worktree of its branch", () => {
  const fixture = createFixture("ses_abc123")
  equal(worktreeOfSession("ses_abc123", fixture.repository), fixture.worktree)
  equal(worktreeOfSession("ses_other", fixture.repository), undefined)
})

test("the changed paths name the files a call created, changed and deleted", () => {
  const fixture = createFixture("ses_abc123")
  const before = readWorktreeState(fixture.worktree)
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  writeFileSync(join(fixture.worktree, "created.txt"), "new\n")
  rmSync(join(fixture.worktree, "removed.txt"))
  const after = readWorktreeState(fixture.worktree)
  deepStrictEqual(changedPathsBetween(before, after), [
    "created.txt",
    "removed.txt",
    "tracked.txt",
  ])
})

test("the tracker hands the tools the paths the call changed in the worktree", () => {
  const fixture = createFixture("ses_abc123")
  rememberWorktreeState("ses_abc123", fixture.repository, fixture.env)
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  deepStrictEqual([...changedPathsOfToolCall("ses_abc123", fixture.repository, fixture.env)], [
    "tracked.txt",
  ])
})

test("a change in the checkout of the repository is not attributed to the session", () => {
  const fixture = createFixture("ses_abc123")
  rememberWorktreeState("ses_abc123", fixture.repository, fixture.env)
  writeFileSync(join(fixture.repository, "tracked.txt"), "two\n")
  deepStrictEqual([...changedPathsOfToolCall("ses_abc123", fixture.repository, fixture.env)], [])
})

test("a session without a worktree of its own gets no changed path", () => {
  const fixture = createFixture("ses_abc123")
  rememberWorktreeState("ses_other", fixture.repository, fixture.env)
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  deepStrictEqual([...changedPathsOfToolCall("ses_other", fixture.repository, fixture.env)], [])
})

test("a file the repository ignores is not reported", () => {
  const fixture = createFixture("ses_abc123")
  rememberWorktreeState("ses_abc123", fixture.repository, fixture.env)
  writeFileSync(join(fixture.worktree, "ignored.txt"), "hidden\n")
  deepStrictEqual([...changedPathsOfToolCall("ses_abc123", fixture.repository, fixture.env)], [])
})

test("a session whose worktree is removed gets no changed path", () => {
  const fixture = createFixture("ses_abc123")
  rememberWorktreeState("ses_abc123", fixture.repository, fixture.env)
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  // The worktree of the session is gone while the session asks for the paths of the call.
  rmSync(fixture.worktree, { recursive: true, force: true })
  deepStrictEqual([...changedPathsOfToolCall("ses_abc123", fixture.repository, fixture.env)], [])
})

test("a file that was changed before the worktree was removed is not reported", () => {
  const fixture = createFixture("ses_abc123")
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  rememberWorktreeState("ses_abc123", fixture.repository, fixture.env)
  // The worktree of the session is gone while the session asks for the paths of the call:
  // the file it held is not a change of the call, the worktree itself was removed.
  rmSync(fixture.worktree, { recursive: true, force: true })
  deepStrictEqual([...changedPathsOfToolCall("ses_abc123", fixture.repository, fixture.env)], [])
})

test("a worktree that is not a worktree of git gets no changed path", () => {
  const fixture = createFixture("ses_abc123")
  const broken = join(fixture.repository, "broken-worktree")
  mkdirSync(broken)
  deepStrictEqual([...readWorktreeState(broken)], [])
})

test("SRQ-AIA-011: the paths a tool call of Codex changed reach the tools", async () => {
  const fixture = createFixture("ses_abc123")
  const adapter = createCodexAdapter()
  // The registry of the machine does not decide whether the hook of this test runs.
  const env = { ...fixture.env, CMONIQ_TOOLS_FILE: join(fixture.repository, "cmoniq-tools.json") }

  // The payload of Codex as it was recorded, with the session and the working directory of the
  // fixture: Codex names the session of the call and the directory the session works in.
  const before = {
    session_id: "ses_abc123",
    turn_id: "01a27602-d216-7c11-8e56-301cbb148ee7",
    transcript_path: "/tmp/codex-capture/rollout.jsonl",
    cwd: fixture.worktree,
    hook_event_name: "PreToolUse",
    model: "gpt-6-luna",
    permission_mode: "default",
    tool_name: "Bash",
    tool_input: { command: "echo two > tracked.txt" },
    tool_use_id: "exec-c837d029-34d3-4f33-9141-3eea828f8f3e",
  }
  const after = { ...before, hook_event_name: "PostToolUse", tool_response: { output: "done" } }

  await runHook({ adapter, tools: [], payload: before, env })
  writeFileSync(join(fixture.worktree, "tracked.txt"), "two\n")
  const result = await runHook({ adapter, tools: [], payload: after, env })

  const event = result.event
  equal(event?.kind, "tool.after")
  deepStrictEqual(event?.kind === "tool.after" ? event.changedPaths : undefined, ["tracked.txt"])
  equal(event?.ide, "codex")
})
