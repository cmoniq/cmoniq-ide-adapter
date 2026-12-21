import assert from "node:assert/strict"
import test from "node:test"

import { createCodexSessionWorktreePort } from "../src/programs/codex-session-worktree.js"

/**
 * The port of Codex for the discipline of the worktree.
 *
 * Codex cannot move a running session into another folder, so the port refuses the move with the
 * way out and lets the session work in the worktree it names.
 */
test("the port of Codex names the folder the session works in", async () => {
  const port = createCodexSessionWorktreePort({
    directory: "/home/dev/projects/simon-workbench",
    sessionId: "01a275ff-43a0-70f3-9e63-170b2dd6d804",
  })

  assert.equal(port.canonicalDirectory, "/home/dev/projects/simon-workbench")
  const location = await port.sessionGet("01a275ff-43a0-70f3-9e63-170b2dd6d804")
  assert.equal(location?.directory, "/home/dev/projects/simon-workbench")
  assert.equal(location?.projectId, "01a275ff-43a0-70f3-9e63-170b2dd6d804")
})

test("the port of Codex refuses the move with the way out", async () => {
  const port = createCodexSessionWorktreePort({
    directory: "/home/dev/projects/simon-workbench",
    sessionId: "01a275ff-43a0-70f3-9e63-170b2dd6d804",
  })

  await assert.rejects(
    () => port.sessionMove("01a275ff-43a0-70f3-9e63-170b2dd6d804", "/tmp/worktree"),
    /Codex cannot move a running session into another folder/,
  )
  assert.match(port.moveHint, /Codex cannot move a running session into another folder/)
})

test("the port of Codex hands the message to the session", async () => {
  const told: string[] = []
  const port = createCodexSessionWorktreePort({
    directory: "/home/dev/projects/simon-workbench",
    sessionId: "01a275ff-43a0-70f3-9e63-170b2dd6d804",
    tell: (text) => {
      told.push(text)
    },
  })

  await port.sessionTell("01a275ff-43a0-70f3-9e63-170b2dd6d804", "work in the worktree")
  assert.deepEqual(told, ["work in the worktree"])
})

