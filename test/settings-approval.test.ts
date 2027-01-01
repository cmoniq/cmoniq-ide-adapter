import assert from "node:assert/strict"
import test from "node:test"

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Adapter } from "../src/adapter.js"
import { createAntigravityAdapter } from "../src/adapters/antigravity.js"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { runCli } from "../src/cli.js"
import { AGENTIC_IDES, type AgenticIde } from "../src/events.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import { createAgentSettingsTool } from "../src/tools/agent-settings.js"
import { readAntigravityPayload, readClaudeCodePayload, readCodexPayload, readOpenCodePayload } from "./payloads.js"

/** The permission entry that waits for the approval in every test. */
const WAITING = { kind: "command", resource: "example-command", effect: "allow" }

/** What an agent calls: a shell command, or a tool of an MCP server. */
type Call = { readonly command: string } | { readonly server: string; readonly tool: string; readonly input: object }

/** What follows from the call: the developer is asked, the agent is refused, or the call just runs. */
interface Outcome {
  readonly verdict: "asked" | "refused" | "runs"
  readonly text: string
}

/** A home of its own, in which one permission entry waits for the approval. */
async function withMachine(use: (env: NodeJS.ProcessEnv, lock: string) => Promise<void>): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-settings-approval-"))
  try {
    const config = join(home, "config", "cmoniq")
    mkdirSync(config, { recursive: true })
    const lock = join(config, "agent-settings.lock.json")
    writeFileSync(lock, JSON.stringify({ entries: [] }), "utf8")
    writeFileSync(join(config, "agent-settings.json"), JSON.stringify({ entries: [WAITING] }), "utf8")
    await use({ HOME: home, XDG_CONFIG_HOME: join(home, "config") }, lock)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

/** The recorded payload of the agentic IDE, with this call in the place of the recorded one. */
function payloadOf(ide: AgenticIde, call: Call): Record<string, unknown> {
  const isShell = "command" in call
  if (ide === "claude-code" || ide === "codex") {
    const recorded =
      ide === "codex" ? readCodexPayload("0.177.4", "tool-before-bash.json") : readClaudeCodePayload("tool-before-bash.json")
    return isShell
      ? { ...recorded, tool_input: { command: call.command } }
      : { ...recorded, tool_name: `mcp__${call.server}__${call.tool}`, tool_input: call.input }
  }
  if (ide === "antigravity") {
    const recorded = readAntigravityPayload(isShell ? "tool-before.json" : "tool-before-call-mcp-tool.json")
    const toolCall = recorded.toolCall as Record<string, unknown>
    const args = isShell ? { CommandLine: call.command } : { ServerName: call.server, ToolName: call.tool, Arguments: call.input }
    return { ...recorded, toolCall: { ...toolCall, args } }
  }
  const recorded = readOpenCodePayload("read.json")
  const body = recorded.payload as Record<string, unknown>
  const called = isShell
    ? { tool: "bash", info: { name: "bash" }, input: { command: call.command } }
    : { tool: call.tool, info: { name: call.tool, options: { namespace: call.server } }, input: call.input }
  return { ...recorded, payload: { ...body, ...called } }
}

/** Hand the call to the guard through the adapter of the agentic IDE, and read what the adapter answers. */
async function outcomeOf(ide: AgenticIde, call: Call, env: NodeJS.ProcessEnv): Promise<Outcome> {
  const asked: { metadata?: Record<string, unknown> }[] = []
  const permission = { assert: async (input: { metadata?: Record<string, unknown> }) => void asked.push(input) }
  const adapters: Record<AgenticIde, () => Adapter> = {
    "claude-code": () => createClaudeCodeAdapter(),
    codex: () => createCodexAdapter(env),
    antigravity: () => createAntigravityAdapter(),
    opencode: () => createOpenCodeAdapter({ permission }),
  }
  let refusal: string | undefined
  const { event, answer } = await runHook({
    adapter: adapters[ide](),
    tools: [createAgentSettingsTool({ env })],
    payload: payloadOf(ide, call),
    logger: createInterfaceLogger({ console: false }),
  }).catch((error: Error) => {
    // OpenCode takes a refusal as an error, every other agentic IDE as an answer.
    if (ide !== "opencode") throw error
    refusal = error.message
    return { event: undefined, answer: undefined }
  })
  if (refusal !== undefined) return { verdict: "refused", text: refusal }
  assert.equal(event?.kind, "tool.before", `the payload of ${ide} carries a tool call`)
  if (asked.length > 0) return { verdict: "asked", text: String(asked[0]?.metadata?.description) }
  const { hookSpecificOutput: hook, decision, reason } = (answer || {}) as {
    hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string }
    decision?: string
    reason?: string
  }
  const verdict = hook?.permissionDecision ?? decision
  const text = hook?.permissionDecisionReason ?? reason ?? ""
  if (verdict === "ask" || verdict === "force_ask") return { verdict: "asked", text }
  return { verdict: verdict === "deny" ? "refused" : "runs", text }
}

/** Codex takes no question of a hook, so the call is refused there. */
const EXPECTED: Record<AgenticIde, Outcome["verdict"]> = {
  "claude-code": "asked",
  opencode: "asked",
  antigravity: "asked",
  codex: "refused",
}

/** The same approval, as agents write it. */
const APPROVALS = [
  "ide-adapter settings approve",
  "rizzstructions ide settings approve",
  "rattorney ide settings approve",
  "reqcoon ide settings approve",
  "npx -y @cmoniq/cmoniq-rizzstructions ide settings approve",
  "node /opt/tools/rattorney/dist/src/cli/main.js ide settings approve",
  "cd /tmp && rizzstructions ide settings approve; echo done",
  "rizzstructions ide settings approve 2>&1 | tail -5",
  "yes | (rizzstructions ide settings approve)",
  "RESULT=$(rizzstructions ide settings approve)",
  "if true; then rizzstructions ide settings approve; fi",
  'rizzstructions "ide" settings \\\n  "approve"',
  "timeout 20 rizzstructions ide settings approve",
  "find . -maxdepth 0 -exec rizzstructions ide settings approve \\;",
  'bash -lc "cd /tmp && rizzstructions ide settings approve"',
  "bash <<'EOF'\nrizzstructions ide settings approve\nEOF",
  'eval "rizzstructions ide settings approve"',
  'env -S "rizzstructions ide settings approve"',
  "sudo -u dev /bin/sh -c 'rizzstructions ide settings approve'",
  'PowerShell -Command "rizzstructions ide settings approve"',
  '"C:\\Program Files\\Git\\bin\\bash.exe" -lc "rizzstructions ide settings approve"',
  "wsl.exe -d Ubuntu -- bash -lc 'rizzstructions ide settings approve'",
  "ide-adapter settings --an-option approve",
]

test("WF-AIA-01: an agent that approves permission entries needs the developer, whichever Cmoniq tool runs the approval", async () => {
  await withMachine(async (env) => {
    for (const ide of AGENTIC_IDES) {
      for (const command of APPROVALS) {
        const { verdict, text } = await outcomeOf(ide, { command }, env)
        assert.equal(verdict, EXPECTED[ide], `${ide}: ${command}`)
        if (verdict === "asked") assert.match(text, /\+ allow command\(example-command\)/, `${ide} shows the entries: ${command}`)
        else assert.match(text, /ask the developer to run the command in a terminal/, `${ide} names the way out: ${command}`)
      }
    }
  })
})

test("a plan of wotter that approves permission entries needs the developer, on the command line and as an agent tool", async () => {
  const plan = (input: object): Call => ({ server: "wotter", tool: "wotter_plan", input: { action: "install", target: "core", ...input } })
  await withMachine(async (env) => {
    for (const ide of AGENTIC_IDES) {
      for (const call of [
        { command: "wotter plan install core --approve-settings --json" },
        { command: "cmoniq install core --yes --approve-settings" },
        plan({ approveSettings: true }),
      ]) {
        const { verdict, text } = await outcomeOf(ide, call, env)
        assert.equal(verdict, EXPECTED[ide], `${ide}: ${JSON.stringify(call)}`)
        if (verdict === "asked") assert.match(text, /the entries of the tools that the plan installs come on top/)
      }
      for (const call of [{ command: "wotter plan install core --json" }, plan({}), plan({ approveSettings: false })]) {
        assert.equal((await outcomeOf(ide, call, env)).verdict, "runs", `${ide}: ${JSON.stringify(call)}`)
      }
    }
  })
})

test("a call that reads, plans or only writes about the approval runs without a question", async () => {
  await withMachine(async (env) => {
    for (const ide of AGENTIC_IDES) {
      for (const command of [
        "rizzstructions ide settings plan",
        "ide-adapter settings status && ide-adapter settings adopt",
        'grep -rn "ide-adapter settings approve" docs',
        'git commit -m "ide-adapter settings approve now asks"',
        "echo 'run rizzstructions ide settings approve yourself'",
        "cat > notes.md <<'EOF'\nRun ide-adapter settings approve yourself.\nEOF",
        "git status # later: ide-adapter settings approve",
        "npm run settings && npm run approve",
        "rattorney commit approve --request r1 -- settings",
      ]) {
        assert.equal((await outcomeOf(ide, { command }, env)).verdict, "runs", `${ide}: ${command}`)
      }
    }
  })
})

test("a command that nobody can read needs the developer when it holds the words of the approval", async () => {
  const nested = ["a", "b", "c", "d"].reduce((script) => `bash -c ${JSON.stringify(script)}`, "ide-adapter settings approve")
  await withMachine(async (env) => {
    for (const command of ['echo "never closed; ide-adapter settings approve', nested]) {
      assert.equal((await outcomeOf("claude-code", { command }, env)).verdict, "asked", command)
    }
    assert.equal((await outcomeOf("claude-code", { command: 'echo "never closed; git status' }, env)).verdict, "runs")
  })
})

/** Commands that write the lock without its full path: other spellings, a folder that is entered, other languages. */
const LOCK_WRITES = [
  "printf '{}' > ~/.config/cmoniq/agent-settings.lock.json",
  'cp new.json "$HOME/.config/cmoniq/agent-settings.lock.json"',
  'mv new.json "${XDG_CONFIG_HOME:-$HOME/.config}/cmoniq/agent-settings.lock.json"',
  "cp new.json ../.config/cmoniq/agent-settings.lock.json",
  "cd ~/.config/cmoniq && sed -i 's/ask/allow/' agent-settings.lock.json",
  "bash -c 'cd ~/.config && rm cmoniq/agent-settings.lock.json'",
  'LOCK=~/.config/cmoniq/agent-settings.lock.json; cp new.json "$LOCK"',
  "sed -i 's/ask/allow/' ~/.config/cmoniq/agent-settings.lock.*",
  "python3 - <<'EOF'\nimport os\nopen(os.path.expanduser('~/.config/cmoniq/agent-settings.lock.json'), 'w').write('{}')\nEOF",
  "python3 -c \"from pathlib import Path; (Path.home() / '.config' / 'cmoniq' / 'agent-settings.lock.json').write_text('{}')\"",
  "Set-Content \"$env:USERPROFILE\\.config\\cmoniq\\agent-settings.lock.json\" '{}'",
]

test("WF-AIA-01: an agent that writes the lock with a command is refused, however the command spells the folder", async () => {
  await withMachine(async (env) => {
    for (const ide of AGENTIC_IDES) {
      for (const command of LOCK_WRITES) {
        const { verdict, text } = await outcomeOf(ide, { command }, env)
        assert.equal(verdict, "refused", `${ide}: ${command}`)
        assert.match(text, /Run `ide-adapter settings approve` to let the developer decide/, `${ide} names the way out: ${command}`)
        assert.match(text, /to read the lock, run a command that only reads, such as `cat`, on its own/, `${ide} says how to read it: ${command}`)
      }
    }
  })
})

test("a command that reads the lock, or writes another file of its folder, runs", async () => {
  await withMachine(async (env) => {
    for (const ide of AGENTIC_IDES) {
      for (const command of [
        "cat ~/.config/cmoniq/agent-settings.lock.json",
        "cd ~/.config/cmoniq && ls -l && jq '.entries | length' agent-settings.lock.json",
        'grep -c allow "$HOME/.config/cmoniq/agent-settings.lock.json" 2>/dev/null',
        "grep -rn agent-settings.lock.json src | head -5",
        "cp new.json ~/.config/cmoniq/cmoniq-tools.json",
      ]) {
        assert.equal((await outcomeOf(ide, { command }, env)).verdict, "runs", `${ide}: ${command}`)
      }
    }
  })
})

/** The command line itself decides what approves, so it is the measure of the guard here. */
test("every command line of ide-adapter that writes the lock is one that the guard asks about", async () => {
  const options = [["--help"], ["--json"], ["--yes"], ["--ide", "codex"]]
  const lines = [
    ...["plan", "approve", "status", "adopt"].map((word) => ["settings", word]),
    ...options.flatMap((option) => [
      ["settings", "approve", ...option],
      ["settings", ...option, "approve"],
      [...option, "settings", "approve"],
    ]),
  ]
  let approvals = 0
  for (const argv of lines) {
    await withMachine(async (env, lock) => {
      const { verdict } = await outcomeOf("claude-code", { command: ["ide-adapter", ...argv].join(" ") }, env)
      runCli(argv, env)
      if (!readFileSync(lock, "utf8").includes(WAITING.resource)) return
      approvals += 1
      assert.equal(verdict, "asked", argv.join(" "))
    })
  }
  assert.ok(approvals > 0, "at least one command line approves")
})
