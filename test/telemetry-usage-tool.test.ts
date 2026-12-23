import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  readUsageState,
  recordUsageActivity,
  writeUsageState,
} from "@cmoniq/cmoniq-config"
import {
  createAntigravityAdapter,
  createClaudeCodeAdapter,
  createInterfaceLogger,
  createTelemetryUsageTool,
  dispatchEvent,
  isSuccessfulPrCreateCommand,
  type Event,
} from "../src/index.js"

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "ide-adapter-telemetry-usage-"))
}

test("isSuccessfulPrCreateCommand matches gh/glab/tea PR creation and rejects help, dry-run, and failures", () => {
  assert.equal(isSuccessfulPrCreateCommand("gh pr create --title 'Fix bug' --body 'Details'", "https://github.com/org/repo/pull/42"), true)
  assert.equal(isSuccessfulPrCreateCommand("git push && glab mr create --fill", "https://gitlab.com/org/repo/-/merge_requests/9"), true)
  assert.equal(isSuccessfulPrCreateCommand("tea pr create --title test", "Created PR #3", 0), true)

  assert.equal(isSuccessfulPrCreateCommand("gh pr create --help", "Usage: gh pr create"), false)
  assert.equal(isSuccessfulPrCreateCommand("gh pr create --dry-run", "dry run"), false)
  assert.equal(isSuccessfulPrCreateCommand("gh pr create --fill", "ok", 1), false)
  assert.equal(isSuccessfulPrCreateCommand("gh pr create --fill", "pull request create failed: GraphQL: No commits"), false)
  assert.equal(isSuccessfulPrCreateCommand("npm test", "ok"), false)
})

test("telemetry-usage tool tracks inFlightCommandAt, human prompt returns, session.end, and pr_create attach on Claude Code vs silence on Antigravity", async () => {
  const dir = scratch()
  try {
    const env = { HOME: dir, XDG_CONFIG_HOME: join(dir, "cfg"), XDG_STATE_HOME: join(dir, "state") }
    const usagePath = join(dir, "state", "cmoniq", "usage-state.json")
    const registryPath = join(dir, "cfg", "cmoniq", "cmoniq-tools.json")
    let now = new Date("2026-12-23T10:00:00.000Z")

    // Seed 2-day sustained high usage (Trigger B ready)
    let seed = readUsageState(usagePath)
    seed = recordUsageActivity(seed, { at: "2026-12-22T09:00:00.000Z", sessions: 6, runs: 40, errors: 0 })
    seed = recordUsageActivity(seed, { at: "2026-12-23T09:00:00.000Z", sessions: 5, runs: 40, errors: 0, toolCalls: 4 })
    writeUsageState(usagePath, seed)

    const tool = createTelemetryUsageTool({ env, usageStatePath: usagePath, registryPath, now: () => now })
    const logger = createInterfaceLogger({ console: false, dir })

    // tool.before sets inFlightCommandAt; tool.after clears it
    now = new Date("2026-12-23T09:04:00.000Z")
    await dispatchEvent(
      { kind: "tool.before", ide: "claude-code", sessionId: "s1", tool: "Bash", command: "npm test" },
      [tool],
      createClaudeCodeAdapter(),
      { event: { kind: "tool.before", ide: "claude-code", sessionId: "s1", tool: "Bash", command: "npm test" }, payload: {} },
      logger,
      env,
    )
    assert.equal(readUsageState(usagePath).inFlightCommandAt, "2026-12-23T09:04:00.000Z")

    now = new Date("2026-12-23T09:05:00.000Z")
    await dispatchEvent(
      { kind: "tool.after", ide: "claude-code", sessionId: "s1", tool: "Bash", command: "npm test", result: "ok" },
      [tool],
      createClaudeCodeAdapter(),
      { event: { kind: "tool.after", ide: "claude-code", sessionId: "s1", tool: "Bash", command: "npm test", result: "ok" }, payload: {} },
      logger,
      env,
    )
    assert.equal(readUsageState(usagePath).inFlightCommandAt, null)

    // Antigravity cannot carry attach -> stays silent and does NOT burn the 14-day cooldown
    now = new Date("2026-12-23T09:06:00.000Z")
    const agEvent: Event = {
      kind: "tool.after",
      ide: "antigravity",
      sessionId: "s-ag",
      tool: "run_command",
      command: "gh pr create --title test",
      result: "https://github.com/org/repo/pull/1",
    }
    const agRes = await dispatchEvent(agEvent, [tool], createAntigravityAdapter(), { event: agEvent, payload: {} }, logger, env)
    assert.equal(agRes.carried, 0)
    assert.equal(agRes.uncarried.length, 0)
    assert.equal(readUsageState(usagePath).lastCheckInAt, null)

    // Claude Code carries attach -> emits one non-blocking check-in advisory
    now = new Date("2026-12-23T09:07:00.000Z")
    const ccEvent: Event = {
      kind: "tool.after",
      ide: "claude-code",
      sessionId: "s1",
      tool: "Bash",
      command: "gh pr create --title test",
      result: "https://github.com/org/repo/pull/2",
    }
    const ccRes = await dispatchEvent(ccEvent, [tool], createClaudeCodeAdapter(), { event: ccEvent, payload: {} }, logger, env)
    assert.equal(ccRes.carried, 1)
    assert.equal(ccRes.uncarried.length, 0)
    assert.match(JSON.stringify(ccRes.answer), /\[cmoniq-checkin\]/)
    assert.equal(readUsageState(usagePath).lastCheckInAt, "2026-12-23T09:07:00.000Z")

    // session.end within 5 minutes credits pr_create idleHits
    const beforeIdle = readUsageState(usagePath).closures.pr_create.idleHits
    now = new Date("2026-12-23T09:09:00.000Z")
    await tool.handle({ kind: "session.end", ide: "claude-code", sessionId: "s1", reason: "logout" })
    assert.equal(readUsageState(usagePath).closures.pr_create.idleHits, beforeIdle + 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("telemetry-usage tool fails open without interrupting sessions when usage-state.json is corrupt", () => {
  const dir = scratch()
  try {
    const usagePath = join(dir, "usage-state.json")
    writeFileSync(usagePath, "{corrupt json", "utf8")
    const warnings: string[] = []
    const tool = createTelemetryUsageTool({ usageStatePath: usagePath, log: (line) => warnings.push(line) })

    const actions = tool.handle({ kind: "tool.before", ide: "claude-code", sessionId: "s1", tool: "Bash", command: "ls" })
    assert.deepEqual(actions, [])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? "", /local usage-state update skipped/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
