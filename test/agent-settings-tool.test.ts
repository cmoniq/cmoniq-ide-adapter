import assert from "node:assert/strict"
import test from "node:test"

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createAgentSettingsTool } from "../src/tools/agent-settings.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { dispatchEvent } from "../src/dispatcher.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import type { Action } from "../src/actions.js"
import type { AgenticIde, Event } from "../src/events.js"
import { readClaudeCodePayload, readOpenCodePayload } from "./payloads.js"

/** The home of a machine with a lock, a personal file and the files of Antigravity. */
function machineWith(entries: readonly unknown[], personal: readonly unknown[] = []): NodeJS.ProcessEnv {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-agent-settings-"))
  const config = join(home, "config", "cmoniq")
  mkdirSync(config, { recursive: true })
  writeFileSync(join(config, "agent-settings.lock.json"), JSON.stringify({ entries }), "utf8")
  writeFileSync(join(config, "agent-settings.json"), JSON.stringify({ entries: personal }), "utf8")
  return { HOME: home, XDG_CONFIG_HOME: join(home, "config") }
}

/** The start of a session of an agentic IDE. */
function sessionStartOf(ide: AgenticIde): Event {
  return { kind: "session.start", ide, sessionId: "session-1", cwd: "/tmp" }
}

/** The call of a tool by an agent. */
function toolBefore(command: string, path?: string): Event {
  return { kind: "tool.before", ide: "antigravity", sessionId: "session-1", tool: "bash", command, path }
}

/** The permissions of the CLI of Antigravity. */
function cliPermissions(env: NodeJS.ProcessEnv): string[] {
  const path = join(env.HOME ?? "", ".gemini", "antigravity-cli", "settings.json")
  const document = JSON.parse(readFileSync(path, "utf8")) as { permissions?: { allow?: string[] } }
  return document.permissions?.allow ?? []
}

/**
 * The settings of the agent, as a tool of the interface.
 *
 * The start of a session re-applies the approved entries that are missing and announces the
 * proposals that wait for an approval.
 */
test("the start of a session re-applies the approved entries that are missing", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const tool = createAgentSettingsTool({ env })

    const actions = await tool.handle(sessionStartOf("antigravity"))

    assert.deepEqual(actions, [], "nothing is said when no proposal waits")
    assert.deepEqual(cliPermissions(env), ["command(git add)"], "the approved entry is in the file of the CLI")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

test("the start of a session announces the proposals that wait for an approval", async () => {
  const env = machineWith(
    [{ kind: "command", resource: "git add", effect: "allow" }],
    [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }],
  )
  try {
    const tool = createAgentSettingsTool({ env })

    const actions = await tool.handle(sessionStartOf("antigravity"))

    assert.equal(actions.length, 1)
    const action = actions[0] as Action
    assert.equal(action.kind, "say")
    assert.match(action.kind === "say" ? action.text : "", /1 permission entries wait for an approval/)
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The guard of the lock: the question about an approval and the refusal of an edit of the lock.
 */
test("an agent that approves the settings gets the question of the developer with the diff", async () => {
  const env = machineWith(
    [{ kind: "command", resource: "git add", effect: "allow" }],
    [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }],
  )
  try {
    const tool = createAgentSettingsTool({ env })

    const actions = await tool.handle(toolBefore("ide-adapter settings approve"))

    assert.equal(actions.length, 1)
    const action = actions[0] as Action
    assert.equal(action.kind, "ask")
    assert.equal(action.kind === "ask" ? action.forced : false, true, "the question is forced")
    assert.match(action.kind === "ask" ? action.reason : "", /mcp\(rattorney\/read_request\)/)
    assert.match(action.kind === "ask" ? action.reason : "", /approve 1 permission entries/)
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

test("an agent that edits the lock of the approved entries is refused", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const tool = createAgentSettingsTool({ env })
    const lockPath = join(env.XDG_CONFIG_HOME ?? "", "cmoniq", "agent-settings.lock.json")

    const actions = await tool.handle(toolBefore("cat > /tmp/other", lockPath))

    assert.equal(actions.length, 1)
    const action = actions[0] as Action
    assert.equal(action.kind, "refuse")
    assert.match(action.kind === "refuse" ? action.reason : "", /lock of the approved permissions/)
    // `uniq` mostly reads, but writes its second file: with the full path of the lock no command runs.
    assert.equal((await tool.handle(toolBefore(`uniq new.json ${lockPath}`)))[0]?.kind, "refuse")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

test("an agent that edits the lock with a path relative to its folder is refused", async () => {
  const env = machineWith([])
  try {
    const patch = (path: string): Event => ({
      kind: "tool.before",
      ide: "codex",
      sessionId: "session-1",
      tool: "apply_patch",
      path,
      cwd: join(env.HOME ?? "", "project"),
    })
    const tool = createAgentSettingsTool({ env })

    assert.equal((await tool.handle(patch("../config/cmoniq/agent-settings.lock.json")))[0]?.kind, "refuse")
    assert.deepEqual(await tool.handle(patch("config/cmoniq/agent-settings.lock.json")), [], "a file of the project")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

test("a call of an agent that is not the approval goes through", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const tool = createAgentSettingsTool({ env })

    assert.deepEqual(await tool.handle(toolBefore("git status")), [])
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The re-apply at the start of a session of Claude Code: the approved entries that are missing
 * in the settings file of the developer are written, and every other key of the file stays.
 */
test("the start of a session of Claude Code re-applies the approved entries that are missing", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const path = join(env.HOME ?? "", ".claude", "settings.json")
    mkdirSync(join(env.HOME ?? "", ".claude"), { recursive: true })
    writeFileSync(path, JSON.stringify({ theme: "dark" }), "utf8")
    const tool = createAgentSettingsTool({ env })

    const actions = await tool.handle(sessionStartOf("claude-code"))

    assert.deepEqual(actions, [], "nothing is said when no proposal waits")
    const document = JSON.parse(readFileSync(path, "utf8")) as { theme: string; permissions?: { allow?: string[] } }
    assert.equal(document.theme, "dark", "the key of the developer stays")
    assert.deepEqual(document.permissions?.allow, ["Bash(git add)"], "the approved entry is in the file")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The start of a session of OpenCode: the drift between the lock and the file of the repository
 * is reported, and the file is not written.
 */
test("the start of a session of OpenCode reports the drift and writes nothing", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const path = join(env.XDG_CONFIG_HOME ?? "", "opencode", "opencode.json")
    mkdirSync(join(env.XDG_CONFIG_HOME ?? "", "opencode"), { recursive: true })
    const before = JSON.stringify({ permissions: [] })
    writeFileSync(path, before, "utf8")
    const tool = createAgentSettingsTool({ env })

    const actions = await tool.handle(sessionStartOf("opencode"))

    assert.equal(actions.length, 1)
    const action = actions[0] as Action
    assert.equal(action.kind, "say")
    assert.match(action.kind === "say" ? action.text : "", /1 permission entries of the lock are missing/)
    assert.equal(readFileSync(path, "utf8"), before, "the file of the repository is not touched")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The question of an approval that the agentic IDE cannot carry: the tool refuses the call and
 * says which agentic IDE cannot ask (SRQ-AIA-003).
 */
test("an agentic IDE that cannot carry the question refuses the call (SRQ-AIA-003)", async () => {
  const env = machineWith(
    [{ kind: "command", resource: "git add", effect: "allow" }],
    [{ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }],
  )
  try {
    const tool = createAgentSettingsTool({ env })
    const adapter = createCodexAdapter(env)
    const event: Event = {
      kind: "tool.before",
      ide: "codex",
      sessionId: "session-1",
      tool: "bash",
      command: "ide-adapter settings approve",
    }

    const result = await dispatchEvent(
      event,
      [tool],
      adapter,
      { event, payload: {} },
      createInterfaceLogger({ console: false }),
    )

    assert.equal(result.uncarried.length, 1, "the question is not carried")
    assert.equal(result.uncarried[0].action.kind, "ask")
    const answer = result.answer as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }
    assert.equal(answer.hookSpecificOutput?.permissionDecision, "deny", "the call is refused")
    assert.match(
      answer.hookSpecificOutput?.permissionDecisionReason ?? "",
      /ide-adapter cannot carry the question of the approval in codex/,
    )
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The re-apply through the payload of Claude Code: the hook of the start of a session writes the
 * approved entries that are missing in the settings file of the developer.
 */
test("the hook of the start of a session of Claude Code re-applies the approved entries", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const path = join(env.HOME ?? "", ".claude", "settings.json")
    mkdirSync(join(env.HOME ?? "", ".claude"), { recursive: true })
    writeFileSync(path, JSON.stringify({ theme: "dark" }), "utf8")

    const result = await runHook({
      adapter: createClaudeCodeAdapter(),
      tools: [createAgentSettingsTool({ env })],
      payload: readClaudeCodePayload("session-start-startup.json"),
      logger: createInterfaceLogger({ console: false }),
    })

    assert.equal(result.event?.kind, "session.start", "the payload carries the start of a session")
    const document = JSON.parse(readFileSync(path, "utf8")) as { permissions?: { allow?: string[] } }
    assert.deepEqual(document.permissions?.allow, ["Bash(git add)"], "the approved entry is in the file")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})

/**
 * The drift through the bus of OpenCode: the event of the start of a session reports the drift
 * between the lock and the file of the repository, and the file stays as it is.
 */
test("the bus of the start of a session of OpenCode reports the drift", async () => {
  const env = machineWith([{ kind: "command", resource: "git add", effect: "allow" }])
  try {
    const path = join(env.XDG_CONFIG_HOME ?? "", "opencode", "opencode.json")
    mkdirSync(join(env.XDG_CONFIG_HOME ?? "", "opencode"), { recursive: true })
    const before = JSON.stringify({ permissions: [] })
    writeFileSync(path, before, "utf8")
    const spoken: { sessionID: string; text: string }[] = []

    const result = await runHook({
      adapter: createOpenCodeAdapter({
        session: {
          synthetic: async (input) => {
            spoken.push(input)
            return {}
          },
        },
      }),
      tools: [createAgentSettingsTool({ env })],
      payload: {
        kind: "session.created",
        payload: readOpenCodePayload("session-created.json").data,
      },
      logger: createInterfaceLogger({ console: false }),
    })

    assert.equal(result.event?.kind, "session.start", "the bus carries the start of a session")
    assert.equal(spoken.length, 1, "the drift is said once")
    assert.match(spoken[0].text, /1 permission entries of the lock are missing/)
    assert.equal(readFileSync(path, "utf8"), before, "the file of the repository is not touched")
  } finally {
    rmSync(env.HOME as string, { recursive: true, force: true })
  }
})
