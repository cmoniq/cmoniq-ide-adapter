import assert from "node:assert/strict"
import test from "node:test"
import {
  createAntigravityAdapter,
  createClaudeCodeAdapter,
  createCodexAdapter,
  createOpenCodeAdapter,
  resolveIdePid,
  runHook,
  type Event,
  type ProcessInfo,
  type Tool,
} from "../src/index.js"

function treeOf(entries: readonly ProcessInfo[]): (pid: number) => ProcessInfo | null {
  const byPid = new Map(entries.map((entry) => [entry.pid, entry]))
  return (pid: number) => byPid.get(pid) ?? null
}

test("resolves Claude Code CLI PID directly and through a shell wrapper", () => {
  const direct = treeOf([
    { pid: 100, ppid: 50, comm: "claude", argv0: "claude" },
    { pid: 101, ppid: 100, comm: "node", argv0: "/usr/local/bin/node" },
  ])
  assert.equal(resolveIdePid("claude-code", { selfPid: 101, parentPid: 100, readProcess: direct }), 100)

  const viaShell = treeOf([
    { pid: 200, ppid: 50, comm: "claude", argv0: "claude" },
    { pid: 201, ppid: 200, comm: "sh", argv0: "/bin/sh" },
    { pid: 202, ppid: 201, comm: "node", argv0: "node" },
  ])
  assert.equal(resolveIdePid("claude-code", { selfPid: 202, parentPid: 201, readProcess: viaShell }), 200)
})

test("resolves Claude Desktop child claude binary PID rather than disclaimer or electron parent", () => {
  const desktop = treeOf([
    { pid: 203260, ppid: 1, comm: "claude-desktop", argv0: "/usr/lib/claude-desktop/claude-desktop" },
    { pid: 377133, ppid: 203260, comm: "disclaimer", argv0: "/usr/lib/claude-desktop/resources/disclaimer" },
    {
      pid: 377134,
      ppid: 377133,
      comm: "claude",
      argv0: "/home/user/.config/Claude/claude-code/2.1.353/95c3acaccb36/claude",
    },
    { pid: 377200, ppid: 377134, comm: "sh", argv0: "/bin/sh" },
    { pid: 377201, ppid: 377200, comm: "node", argv0: "node" },
  ])
  assert.equal(resolveIdePid("claude-code", { selfPid: 377201, parentPid: 377200, readProcess: desktop }), 377134)
})

test("resolves Antigravity CLI (agy) and Antigravity Desktop (language_server) PIDs", () => {
  const cli = treeOf([
    { pid: 1786466, ppid: 1786336, comm: "agy", argv0: "agy" },
    { pid: 1786500, ppid: 1786466, comm: "sh", argv0: "/bin/sh" },
    { pid: 1786501, ppid: 1786500, comm: "node", argv0: "node" },
  ])
  assert.equal(resolveIdePid("antigravity", { selfPid: 1786501, parentPid: 1786500, readProcess: cli }), 1786466)

  const desktop = treeOf([
    { pid: 1418730, ppid: 1, comm: "antigravity", argv0: "/home/user/Downloads/Antigravity-x64/antigravity" },
    {
      pid: 1418851,
      ppid: 1418730,
      comm: "language_server",
      argv0: "/home/user/Downloads/Antigravity-x64/resources/bin/language_server",
    },
    { pid: 1419100, ppid: 1418851, comm: "bash", argv0: "/bin/bash" },
    { pid: 1419101, ppid: 1419100, comm: "node", argv0: "node" },
  ])
  assert.equal(
    resolveIdePid("antigravity", { selfPid: 1419101, parentPid: 1419100, readProcess: desktop }),
    1418851,
  )
})

test("resolves Codex CLI and ChatGPT Desktop codex app-server PIDs", () => {
  const cli = treeOf([
    { pid: 5000, ppid: 4000, comm: "codex", argv0: "/usr/local/bin/codex" },
    { pid: 5001, ppid: 5000, comm: "node", argv0: "node" },
  ])
  assert.equal(resolveIdePid("codex", { selfPid: 5001, parentPid: 5000, readProcess: cli }), 5000)

  const desktop = treeOf([
    { pid: 26401, ppid: 1, comm: "ChatGPT", argv0: "/usr/lib/chatgpt/ChatGPT" },
    { pid: 27891, ppid: 26401, comm: "ChatGPT", argv0: "/usr/lib/chatgpt/ChatGPT" },
    { pid: 28061, ppid: 27891, comm: "codex", argv0: "/usr/lib/chatgpt/resources/codex" },
    { pid: 28900, ppid: 28061, comm: "sh", argv0: "/bin/sh" },
    { pid: 28901, ppid: 28900, comm: "node", argv0: "node" },
  ])
  assert.equal(resolveIdePid("codex", { selfPid: 28901, parentPid: 28900, readProcess: desktop }), 28061)
})

test("resolves OpenCode in-process PID and returns undefined outside an IDE tree", () => {
  const opencode = treeOf([
    { pid: 1523499, ppid: 1, comm: "opencode", argv0: "/home/user/.opencode/bin/opencode" },
  ])
  assert.equal(resolveIdePid("opencode", { selfPid: 1523499, parentPid: 1, readProcess: opencode }), 1523499)

  const plainTerminal = treeOf([
    { pid: 900, ppid: 1, comm: "bash", argv0: "/bin/bash" },
    { pid: 901, ppid: 900, comm: "node", argv0: "/usr/local/bin/node" },
  ])
  for (const ide of ["opencode", "claude-code", "antigravity", "codex"] as const) {
    assert.equal(resolveIdePid(ide, { selfPid: 901, parentPid: 900, readProcess: plainTerminal }), undefined)
  }
})

test("runHook forwards idePid onto dispatched events across all four IDE adapters", async () => {
  const seen: Event[] = []
  const recorder: Tool = {
    id: "recorder",
    handle: (event) => {
      seen.push(event)
      return []
    },
  }

  await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [recorder],
    payload: { hook_event_name: "SessionStart", session_id: "s-cc", source: "startup", cwd: "/tmp" },
    idePid: 3466080,
  })
  await runHook({
    adapter: createAntigravityAdapter(),
    tools: [recorder],
    payload: { hookEventName: "SessionStart", conversationId: "s-ag", cwd: "/tmp" },
    idePid: 1786466,
  })
  await runHook({
    adapter: createCodexAdapter(),
    tools: [recorder],
    payload: { hook_event_name: "SessionStart", session_id: "s-cx", source: "startup", cwd: "/tmp" },
    idePid: 28061,
  })
  await runHook({
    adapter: createOpenCodeAdapter({ session: {} }),
    tools: [recorder],
    payload: { kind: "prompt", payload: { sessionID: "s-oc", prompt: { text: "hi" } } },
    idePid: 1523499,
  })

  assert.deepEqual(
    seen.map((event) => [event.ide, event.sessionId, event.idePid]),
    [
      ["claude-code", "s-cc", 3466080],
      ["antigravity", "s-ag", 1786466],
      ["codex", "s-cx", 28061],
      ["opencode", "s-oc", 1523499],
    ],
  )
})
