import { strictEqual } from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

test("the OpenCode program connects the discipline of the worktree to the host", async () => {
  const { createOpenCodeProgram } = await import("../src/index.js")
  const repo = mkdtempSync(join(tmpdir(), "opencode-port-"))
  execFileSync("git", ["init", "-q", "-b", "main", repo])
  mkdirSync(join(repo, ".rattorney"))
  writeFileSync(join(repo, ".rattorney/worktree.json"), "{}")
  let registrations = 0
  let reads = 0
  let prompt: (input: unknown) => Promise<void> = async () => {}
  const ctx = {
    location: { directory: repo },
    session: {
      hook(name: string, handler: typeof prompt) { if (name === "prompt") prompt = handler },
      async move() {},
      async get() { reads++; return undefined },
    },
    tool: { hook() {} },
    worktree: { async transform() { registrations++ } },
    event: { async *subscribe() {} },
  }
  try {
    const close = await createOpenCodeProgram(ctx as unknown as Parameters<typeof createOpenCodeProgram>[0],
      { tools: [] })
    await prompt({ sessionID: "ses_port", prompt: { text: "hello" } })
    close()
    strictEqual(registrations, 1, "the strategy of the worktree is registered")
    strictEqual(reads, 0, "the adapter creates no worktree of the session")
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})
