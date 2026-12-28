import { deepStrictEqual, equal, ok } from "node:assert"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, test } from "node:test"
import type { Adapter } from "../src/adapter.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { changedPathsOfToolCall } from "../src/changed-paths/changed-paths-tracker.js"
import { sessionBranch } from "../src/changed-paths/session-worktree.js"
import type { Event } from "../src/events.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"

/**
 * Cross-IDE changedPaths attribution matrix (SRQ-AIA-011) and missing-marker non-attribution
 * matrix (SRQ-AIA-019) across OpenCode, Claude Code, Codex, and Antigravity.
 *
 * Proves TST-AIA-011 and TST-AIA-019 deterministically for edit tool, shell command, script,
 * and MCP tool mutations (creating, changing, and deleting files while excluding gitignored
 * paths) and for repositories lacking `.rattorney/worktree.json`.
 */

type IdeName = "opencode" | "claude-code" | "codex" | "antigravity"
type Mechanism = "edit" | "shell" | "script" | "mcp"

const IDES: readonly IdeName[] = ["opencode", "claude-code", "codex", "antigravity"]
const MECHANISMS: readonly Mechanism[] = ["edit", "shell", "script", "mcp"]
const EXPECTED_CHANGED_PATHS = ["created.txt", "removed.txt", "tracked.txt"]

const roots: string[] = []

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

/** Run git inside a fixture directory without ambient host hooks. */
function git(directory: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" })
}

interface MatrixFixture {
  readonly repository: string
  readonly worktree: string
  readonly env: NodeJS.ProcessEnv
}

/** Build an isolated git repository with optional `.rattorney/worktree.json` marker and session worktree. */
function createMatrixFixture(sessionId: string, options: { readonly withMarker: boolean }): MatrixFixture {
  const root = mkdtempSync(join(tmpdir(), "ide-adapter-matrix-"))
  roots.push(root)
  const repository = join(root, "repository")
  const worktree = join(root, "worktree")
  const state = join(root, "state")
  mkdirSync(repository)
  mkdirSync(state)
  mkdirSync(join(root, "hooks"))
  git(repository, ["init", "-q", "-b", "main"])
  git(repository, ["config", "core.hooksPath", join(root, "hooks")])
  git(repository, ["config", "user.email", "test@localhost"])
  git(repository, ["config", "user.name", "Test"])
  if (options.withMarker) {
    mkdirSync(join(repository, ".rattorney"))
    writeFileSync(join(repository, ".rattorney", "worktree.json"), "{}\n")
  }
  writeFileSync(join(repository, "tracked.txt"), "before\n")
  writeFileSync(join(repository, "removed.txt"), "remove-me\n")
  writeFileSync(join(repository, ".gitignore"), "ignored.txt\n")
  writeFileSync(
    join(repository, "mutate.mjs"),
    [
      'import { rmSync, writeFileSync } from "node:fs"',
      'writeFileSync("tracked.txt", "after-script\\n")',
      'writeFileSync("created.txt", "created-script\\n")',
      'rmSync("removed.txt")',
      'writeFileSync("ignored.txt", "ignored-script\\n")',
    ].join("\n") + "\n",
  )
  git(repository, ["add", "-A"])
  git(repository, ["commit", "-q", "-m", "initial"])
  git(repository, ["worktree", "add", "-q", "-b", sessionBranch(sessionId), worktree])
  const env: NodeJS.ProcessEnv = {
    XDG_STATE_HOME: state,
    CMONIQ_TOOLS_FILE: join(root, "cmoniq-tools.json"),
  }
  return { repository, worktree, env }
}

/** Create the adapter for one IDE rooted at `cwd`. */
function adapterFor(ide: IdeName, cwd: string, env: NodeJS.ProcessEnv): Adapter {
  switch (ide) {
    case "opencode":
      return createOpenCodeAdapter({}, { cwd })
    case "claude-code":
      return createClaudeCodeAdapter()
    case "codex":
      return createCodexAdapter(env)
    case "antigravity":
      return createAntigravityAdapter()
  }
}

/** Build native `tool.before` and `tool.after` payloads for one IDE and mutation mechanism. */
function payloadsFor(
  ide: IdeName,
  mechanism: Mechanism,
  sessionId: string,
  cwd: string,
): { readonly before: unknown; readonly after: unknown } {
  if (ide === "opencode") {
    const descriptor =
      mechanism === "edit"
        ? { info: { name: "edit" }, input: { filePath: join(cwd, "tracked.txt") } }
        : mechanism === "shell"
          ? { info: { name: "bash" }, input: { command: "sh -c 'mutate'" } }
          : mechanism === "script"
            ? { info: { name: "bash" }, input: { command: "node mutate.mjs" } }
            : { info: { name: "write_note", options: { namespace: "notes" } }, input: { path: "created.txt" } }
    const base = { sessionID: sessionId, messageID: `msg-${mechanism}`, ...descriptor }
    return {
      before: { kind: "tool.before", payload: base },
      after: { kind: "tool.after", payload: { ...base, result: { output: "ok" } } },
    }
  }
  if (ide === "claude-code") {
    const call =
      mechanism === "edit"
        ? { tool_name: "Edit", tool_input: { file_path: join(cwd, "tracked.txt") } }
        : mechanism === "shell"
          ? { tool_name: "Bash", tool_input: { command: "sh -c 'mutate'" } }
          : mechanism === "script"
            ? { tool_name: "Bash", tool_input: { command: "node mutate.mjs" } }
            : { tool_name: "mcp__notes__write_note", tool_input: { path: "created.txt" } }
    const base = { session_id: sessionId, cwd, prompt_id: `p-${mechanism}`, ...call }
    return {
      before: { ...base, hook_event_name: "PreToolUse" },
      after: { ...base, hook_event_name: "PostToolUse", tool_response: { content: [{ type: "text", text: "ok" }] } },
    }
  }
  if (ide === "codex") {
    const call =
      mechanism === "edit"
        ? { tool_name: "apply_patch", tool_input: { command: "*** Update File: tracked.txt\n@@\n-before\n+after\n" } }
        : mechanism === "shell"
          ? { tool_name: "Bash", tool_input: { command: "sh -c 'mutate'" } }
          : mechanism === "script"
            ? { tool_name: "Bash", tool_input: { command: "node mutate.mjs" } }
            : { tool_name: "mcp__notes__write_note", tool_input: { path: "created.txt" } }
    const base = {
      session_id: sessionId,
      turn_id: `turn-${mechanism}`,
      transcript_path: "/tmp/codex/rollout.jsonl",
      cwd,
      model: "gpt-6-luna",
      permission_mode: "default",
      tool_use_id: `use-${mechanism}`,
      ...call,
    }
    return {
      before: { ...base, hook_event_name: "PreToolUse" },
      after: { ...base, hook_event_name: "PostToolUse", tool_response: { output: "ok" } },
    }
  }
  const toolCall =
    mechanism === "edit"
      ? { name: "edit_file", args: { Path: join(cwd, "tracked.txt") } }
      : mechanism === "shell"
        ? { name: "run_command", args: { CommandLine: "sh -c 'mutate'" } }
        : mechanism === "script"
          ? { name: "run_command", args: { CommandLine: "node mutate.mjs" } }
          : {
              name: "call_mcp_tool",
              args: { ServerName: "notes", ToolName: "write_note", Arguments: { path: "created.txt" } },
            }
  const base = { conversationId: sessionId, cwd, toolCall }
  return {
    before: { ...base, hookEventName: "PreToolUse" },
    after: { ...base, hookEventName: "PostToolUse", result: "ok" },
  }
}

/** Mutate tracked.txt (edit), created.txt (create), removed.txt (delete), and ignored.txt (ignored). */
function applyMutation(mechanism: Mechanism, directory: string): void {
  if (mechanism === "shell") {
    execFileSync(
      "sh",
      [
        "-c",
        "printf 'after-shell\\n' > tracked.txt && printf 'created-shell\\n' > created.txt && rm -f removed.txt && printf 'ignored-shell\\n' > ignored.txt",
      ],
      { cwd: directory },
    )
    return
  }
  if (mechanism === "script") {
    execFileSync(process.execPath, [join(directory, "mutate.mjs")], { cwd: directory })
    return
  }
  writeFileSync(join(directory, "tracked.txt"), `after-${mechanism}\n`)
  writeFileSync(join(directory, "created.txt"), `created-${mechanism}\n`)
  rmSync(join(directory, "removed.txt"))
  writeFileSync(join(directory, "ignored.txt"), `ignored-${mechanism}\n`)
}

/** Spy tool recording every normalized event dispatched by `runHook`. */
function createSpyTool(): { readonly tool: Tool; readonly events: Event[] } {
  const events: Event[] = []
  return {
    events,
    tool: {
      id: "changed-paths-spy",
      handle(event) {
        events.push(event)
        return []
      },
    },
  }
}

test("SRQ-AIA-011: edit tool, shell command, script, and MCP tool produce identical changedPaths across OpenCode, Claude Code, Codex, and Antigravity", async () => {
  for (const ide of IDES) {
    for (const mechanism of MECHANISMS) {
      const sessionId = `ses_${ide.replace(/[^a-z]/g, "")}_${mechanism}`
      const fixture = createMatrixFixture(sessionId, { withMarker: true })
      const adapter = adapterFor(ide, fixture.worktree, fixture.env)
      const spy = createSpyTool()
      const { before, after } = payloadsFor(ide, mechanism, sessionId, fixture.worktree)

      await runHook({ adapter, tools: [spy.tool], payload: before, env: fixture.env })
      applyMutation(mechanism, fixture.worktree)
      const result = await runHook({ adapter, tools: [spy.tool], payload: after, env: fixture.env })

      const afterEvent = spy.events.find((event) => event.kind === "tool.after")
      ok(afterEvent && afterEvent.kind === "tool.after", `${ide}/${mechanism} dispatched tool.after`)
      equal(afterEvent.ide, ide, `${ide}/${mechanism} preserves IDE identity`)
      if (mechanism === "mcp") {
        equal(afterEvent.tool, "mcp__notes__write_note", `${ide}/mcp normalizes MCP tool name`)
      }
      deepStrictEqual(
        afterEvent.changedPaths,
        EXPECTED_CHANGED_PATHS,
        `${ide}/${mechanism} attributes created, modified, and deleted paths while excluding gitignored files`,
      )
      deepStrictEqual(
        result.event?.kind === "tool.after" ? result.event.changedPaths : undefined,
        EXPECTED_CHANGED_PATHS,
        `${ide}/${mechanism} returns identical changedPaths on runHook result`,
      )
    }
  }
})

test("SRQ-AIA-019: a repository without .rattorney/worktree.json attributes zero changed paths across OpenCode, Claude Code, Codex, and Antigravity", async () => {
  for (const ide of IDES) {
    for (const target of ["checkout", "branch-worktree"] as const) {
      const sessionId = `ses_nomarker_${ide.replace(/[^a-z]/g, "")}_${target.replace(/[^a-z]/g, "")}`
      const fixture = createMatrixFixture(sessionId, { withMarker: false })
      const cwd = target === "checkout" ? fixture.repository : fixture.worktree
      const adapter = adapterFor(ide, cwd, fixture.env)
      const spy = createSpyTool()
      const { before, after } = payloadsFor(ide, "shell", sessionId, cwd)

      await runHook({ adapter, tools: [spy.tool], payload: before, env: fixture.env })
      applyMutation("shell", cwd)
      const result = await runHook({ adapter, tools: [spy.tool], payload: after, env: fixture.env })

      const afterEvent = spy.events.find((event) => event.kind === "tool.after")
      ok(afterEvent && afterEvent.kind === "tool.after", `${ide}/${target} dispatched tool.after`)
      equal(
        afterEvent.changedPaths,
        undefined,
        `${ide}/${target} without .rattorney/worktree.json leaves changedPaths undefined`,
      )
      equal(
        result.event?.kind === "tool.after" ? result.event.changedPaths : "wrong-kind",
        undefined,
        `${ide}/${target} runHook result carries no changedPaths`,
      )
      deepStrictEqual(
        [...changedPathsOfToolCall(sessionId, cwd, fixture.env)],
        [],
        `${ide}/${target} changedPathsOfToolCall returns empty list`,
      )
    }
  }
})
