/**
 * Tests for `ide-adapter quota <status|wire|unwire|ingest>` and Claude Code quota parsers:
 * - Claude Code `statusLine` JSON parsing & privacy stripping
 * - Claude Code headless `stream-json` NDJSON streaming parser (bounded memory, latest-window merge)
 * - Non-destructive `~/.claude/settings.json` `statusLine` wiring, legacy migration, and unwiring
 * - End-to-end CLI `ide-adapter quota ingest` piping normalized JSON to `quotapus sync-quota --from-stdin`
 */

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import {
  IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND,
  LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND,
  MAX_STREAM_JSON_STDIN_BYTES,
  formatClaudeStatusLine,
  parseClaudeStatusLineInput,
  parseClaudeStreamJsonInput,
  readClaudeStatusLineState,
  runIdeAdapterCli,
  streamClaudeStreamJson,
  unwireClaudeStatusLine,
  wireClaudeStatusLine,
} from "../src/index.js"

const CLI_PATH = fileURLToPath(new URL("../src/cli.js", import.meta.url))

const CLAUDE_STATUSLINE_FIXTURE = {
  model: { display_name: "Claude Opus" },
  context_window: { used_percentage: 22.4 },
  cwd: "/tmp/private-project",
  workspace: { current_dir: "/tmp/private-project" },
  transcript_path: "/tmp/example-claude/projects/secret.jsonl",
  rate_limits: {
    five_hour: { used_percentage: 23.5, resets_at: 1798223961 },
    seven_day: { used_percentage: 41.2, resets_at: 1798324592 },
  },
}

function runCliWithStdin(
  args: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly stdin?: string | Buffer } = {},
): Promise<{ readonly status: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, ["--no-warnings", CLI_PATH, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        ...options.env,
      },
    })
    let stdout = ""
    let stderr = ""
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.stdin.on("error", () => {
      // Ignore EPIPE when child exits early.
    })
    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin)
    }
    child.stdin.end()
    child.on("close", (status) => resolvePromise({ status, stdout, stderr }))
  })
}

describe("Claude Code statusLine parser", () => {
  it("extracts normalized 5h/week windows while stripping local paths and handling absent rate_limits", () => {
    const readAt = "2026-12-25T13:40:00.000Z"
    const parsed = parseClaudeStatusLineInput(JSON.stringify(CLAUDE_STATUSLINE_FIXTURE), readAt, "laptop")
    assert.equal(parsed.ok, true)
    if (!parsed.ok || parsed.empty) assert.fail("expected populated Claude snapshot")

    assert.equal(parsed.snapshot.subscription, "claude")
    assert.equal(parsed.snapshot.source, "claude-statusline")
    assert.equal(parsed.snapshot.sourceMachine, "laptop")
    const serialized = JSON.stringify(parsed.snapshot)
    assert.equal(serialized.includes("private-project"), false)
    assert.equal(serialized.includes("secret.jsonl"), false)
    assert.equal(formatClaudeStatusLine(parsed.snapshot.windows), "Claude 5h: 77% left | week: 59% left")

    const preFirstTurn = parseClaudeStatusLineInput(JSON.stringify({ cwd: "/tmp" }), readAt)
    assert.equal(preFirstTurn.ok, true)
    if (preFirstTurn.ok) assert.equal(preFirstTurn.empty, true)
  })
})

describe("Claude Code stream-json NDJSON parser", () => {
  it("merges separate five_hour and seven_day rate_limit_event lines keeping latest without transcript leakage", () => {
    const readAt = "2026-12-28T20:00:00.000Z"
    const stream = [
      JSON.stringify({ type: "system", subtype: "init", cwd: "/srv/secret-workspace" }),
      JSON.stringify({ type: "user", message: { content: "SUPER_SECRET_USER_PROMPT_TOKEN_XYZ" } }),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.15, resetsAt: 1798500000 },
      }),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "seven_day", utilization: 0.42, resetsAt: 1799000000 },
      }),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.28, resetsAt: 1798500600 },
      }),
    ].join("\n")

    const parsed = parseClaudeStreamJsonInput(stream, readAt, "worker-board")
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.subscription, "claude")
    assert.equal(parsed.value.source, "claude-stream-json")
    assert.equal(parsed.value.sourceMachine, "worker-board")
    assert.deepEqual(parsed.value.windows, [
      { model: "general", window: "5h", shareLeft: 0.72, resetAt: new Date(1798500600 * 1000).toISOString() },
      { model: "general", window: "week", shareLeft: 0.58, resetAt: new Date(1799000000 * 1000).toISOString() },
    ])
    const serialized = JSON.stringify(parsed.value)
    assert.equal(serialized.includes("SUPER_SECRET"), false)
    assert.equal(serialized.includes("secret-workspace"), false)
  })

  it("handles rejected events, untouched 100% windows, ignores side limits, and enforces stream maxBytes", async () => {
    const readAt = "2026-12-28T20:05:00.000Z"
    const stream = [
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "seven_day_sonnet", utilization: 0.9, resetsAt: 1799000000 },
      }),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1798503600 },
      }),
      JSON.stringify({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "seven_day", utilization: 0 },
      }),
    ].join("\n")

    const parsed = parseClaudeStreamJsonInput(stream, readAt)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.value.note, "rate_limit_reached")
    assert.equal(parsed.value.windows.length, 2)
    assert.equal(parsed.value.windows[0]?.shareLeft, 0)
    assert.equal(parsed.value.windows[1]?.shareLeft, 1)
    assert.equal(parsed.value.windows[1]?.resetAt, undefined)

    // Streaming across chunk boundaries & enforcing maxBytes
    const line = `${JSON.stringify({
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.2, resetsAt: 1798503600 },
    })}\n`
    async function* chunked(text: string): AsyncGenerator<Buffer> {
      for (let i = 0; i < text.length; i += 7) yield Buffer.from(text.slice(i, i + 7), "utf8")
    }
    const okStream = await streamClaudeStreamJson(chunked(line), { maxBytes: 1024, readAt })
    assert.equal(okStream.ok, true)

    const tooBig = await streamClaudeStreamJson(chunked(line.repeat(5)), { maxBytes: 50, readAt })
    assert.equal(tooBig.ok, false)
    if (!tooBig.ok) assert.match(tooBig.reason, /maximum size/)
  })

  it("rejects streams without valid rate_limit_event without echoing prompt text", () => {
    const readAt = "2026-12-28T20:10:00.000Z"
    const empty = parseClaudeStreamJsonInput("   \n", readAt)
    assert.equal(empty.ok, false)

    const noEvents = parseClaudeStreamJsonInput(
      JSON.stringify({ type: "user", message: { content: "DO_NOT_ECHO_PROMPT_SECRET" } }),
      readAt,
    )
    assert.equal(noEvents.ok, false)
    if (!noEvents.ok) assert.equal(noEvents.reason.includes("DO_NOT_ECHO_PROMPT_SECRET"), false)
  })
})

describe("Claude Code settings.json statusLine wiring and legacy migration", () => {
  it("wires fresh settings, migrates legacy quotapus statusLine, unwires cleanly, and preserves custom statusLine", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "ide-adapter-quota-wire-"))
    const claudeDir = join(tempDir, ".claude")
    const settingsPath = join(claudeDir, "settings.json")
    const env = { ...process.env, HOME: tempDir, CLAUDE_CONFIG_DIR: claudeDir }
    try {
      mkdirSync(claudeDir, { recursive: true })
      writeFileSync(settingsPath, `${JSON.stringify({ theme: "dark" }, null, 2)}\n`, "utf8")

      assert.equal(readClaudeStatusLineState(settingsPath), "absent")

      // Dry-run does not modify file
      const dryWire = wireClaudeStatusLine(settingsPath, { dryRun: true })
      assert.equal(dryWire.ok, true)
      if (dryWire.ok) assert.equal(dryWire.state, "written")
      assert.equal(readClaudeStatusLineState(settingsPath), "absent")

      // Real wire
      const wired = wireClaudeStatusLine(settingsPath)
      assert.equal(wired.ok, true)
      if (wired.ok) assert.equal(wired.state, "written")
      assert.equal(readClaudeStatusLineState(settingsPath), "ide-adapter")
      const afterWire = JSON.parse(readFileSync(settingsPath, "utf8")) as {
        theme: string
        statusLine?: { command: string }
      }
      assert.equal(afterWire.theme, "dark")
      assert.equal(afterWire.statusLine?.command, IDE_ADAPTER_CLAUDE_STATUSLINE_COMMAND)

      // Idempotent second wire
      const again = wireClaudeStatusLine(settingsPath)
      assert.equal(again.ok, true)
      if (again.ok) assert.equal(again.state, "unchanged")

      // Unwire removes ide-adapter statusLine and keeps theme
      const unwired = unwireClaudeStatusLine(settingsPath)
      assert.equal(unwired.removed, true)
      assert.equal(unwired.previousState, "ide-adapter")
      assert.equal(readClaudeStatusLineState(settingsPath), "absent")
      assert.equal((JSON.parse(readFileSync(settingsPath, "utf8")) as { theme: string }).theme, "dark")

      // Legacy quotapus statusLine migrates seamlessly on wire
      writeFileSync(
        settingsPath,
        `${JSON.stringify({ theme: "dark", statusLine: { type: "command", command: LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND } }, null, 2)}\n`,
        "utf8",
      )
      assert.equal(readClaudeStatusLineState(settingsPath), "legacy-quotapus")
      const migrated = wireClaudeStatusLine(settingsPath)
      assert.equal(migrated.ok, true)
      if (migrated.ok) assert.equal(migrated.state, "migrated")
      assert.equal(readClaudeStatusLineState(settingsPath), "ide-adapter")

      // Legacy quotapus statusLine is also cleanly removed by unwire
      writeFileSync(
        settingsPath,
        `${JSON.stringify({ statusLine: { type: "command", command: LEGACY_QUOTAPUS_CLAUDE_STATUSLINE_COMMAND } }, null, 2)}\n`,
        "utf8",
      )
      const unwiredLegacy = unwireClaudeStatusLine(settingsPath)
      assert.equal(unwiredLegacy.removed, true)
      assert.equal(unwiredLegacy.previousState, "legacy-quotapus")

      // Custom user statusLine is never overwritten and never removed
      const customRaw = `${JSON.stringify({ statusLine: { type: "command", command: "my-custom-status" } }, null, 2)}\n`
      writeFileSync(settingsPath, customRaw, "utf8")
      assert.equal(readClaudeStatusLineState(settingsPath), "custom")
      const refused = wireClaudeStatusLine(settingsPath)
      assert.equal(refused.ok, false)
      assert.equal(readFileSync(settingsPath, "utf8"), customRaw)
      const safeUnwire = unwireClaudeStatusLine(settingsPath)
      assert.equal(safeUnwire.removed, false)
      assert.equal(safeUnwire.preserved, true)
      assert.equal(readFileSync(settingsPath, "utf8"), customRaw)

      // Synchronous CLI status / wire refusal check
      assert.equal(runIdeAdapterCli(["quota", "status", "--json"], env), 0)
      assert.equal(runIdeAdapterCli(["quota", "wire", "--ide", "claude-code"], env), 1)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe("end-to-end ide-adapter quota ingest CLI", () => {
  it("pipes normalized statusline & stream-json snapshots to quotapus --from-stdin, fails open on --print-status, and fails closed on bad stream-json", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "ide-adapter-quota-ingest-"))
    const captureLog = join(tempDir, "captured-quotapus-calls.jsonl")
    const fakeQuotapus = join(tempDir, "fake-quotapus")
    const failingQuotapus = join(tempDir, "failing-quotapus")

    writeFileSync(
      fakeQuotapus,
      `#!${process.execPath}
const fs = require("node:fs");
let data = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { data += c; });
process.stdin.on("end", () => {
  fs.appendFileSync(${JSON.stringify(captureLog)}, JSON.stringify({ argv: process.argv.slice(2), stdin: JSON.parse(data) }) + "\\n");
  process.stdout.write(JSON.stringify({ ok: true, recordedHistory: true }) + "\\n");
});
`,
      "utf8",
    )
    chmodSync(fakeQuotapus, 0o755)

    writeFileSync(failingQuotapus, `#!${process.execPath}\nprocess.stderr.write("server unreachable\\n"); process.exit(1);\n`, "utf8")
    chmodSync(failingQuotapus, 0o755)

    try {
      // 1. statusline --print-status pipes normalized JSON to quotapus and prints concise status bar
      const slRun = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "statusline", "--print-status", "--machine", "dev-workstation"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: fakeQuotapus },
          stdin: JSON.stringify(CLAUDE_STATUSLINE_FIXTURE),
        },
      )
      assert.equal(slRun.status, 0, slRun.stderr)
      assert.equal(slRun.stdout.trim(), "Claude 5h: 77% left | week: 59% left")

      // 2. stream-json pipes merged snapshot without transcript leakage
      const ndjson = [
        JSON.stringify({ type: "user", message: { content: "TOP_SECRET_PROMPT" } }),
        JSON.stringify({
          type: "rate_limit_event",
          rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.3, resetsAt: 1798500000 },
        }),
        JSON.stringify({
          type: "rate_limit_event",
          rate_limit_info: { status: "allowed", rateLimitType: "seven_day", utilization: 0.5, resetsAt: 1799000000 },
        }),
      ].join("\n")

      const streamRun = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "stream-json", "--machine", "worker-board", "--json"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: fakeQuotapus },
          stdin: ndjson,
        },
      )
      assert.equal(streamRun.status, 0, streamRun.stderr)
      const streamBody = JSON.parse(streamRun.stdout) as { ok: boolean; recordedHistory: boolean; snapshot: { source: string } }
      assert.equal(streamBody.ok, true)
      assert.equal(streamBody.recordedHistory, true)
      assert.equal(streamBody.snapshot.source, "claude-stream-json")

      // Verify exact calls forwarded to quotapus
      const recorded = readFileSync(captureLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { argv: string[]; stdin: Record<string, unknown> })
      assert.equal(recorded.length, 2)
      assert.deepEqual(recorded[0]?.argv, ["sync-quota", "--from-stdin", "--json", "--machine", "dev-workstation"])
      assert.equal(recorded[0]?.stdin.subscription, "claude")
      assert.equal(recorded[0]?.stdin.source, "claude-statusline")
      assert.equal(JSON.stringify(recorded[0]?.stdin).includes("private-project"), false)
      assert.deepEqual(recorded[1]?.argv, ["sync-quota", "--from-stdin", "--json", "--machine", "worker-board"])
      assert.equal(recorded[1]?.stdin.source, "claude-stream-json")
      assert.equal(JSON.stringify(recorded[1]?.stdin).includes("TOP_SECRET_PROMPT"), false)

      // 3. --stdout outputs raw normalized JSON without calling quotapus
      const stdoutOnly = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "statusline", "--stdout"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: failingQuotapus },
          stdin: JSON.stringify(CLAUDE_STATUSLINE_FIXTURE),
        },
      )
      assert.equal(stdoutOnly.status, 0, stdoutOnly.stderr)
      const emitted = JSON.parse(stdoutOnly.stdout) as { subscription: string; windows: unknown[] }
      assert.equal(emitted.subscription, "claude")
      assert.equal(emitted.windows.length, 2)

      // 4. --print-status fails open (exit 0 + status bar) when quotapus fails
      const failOpen = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "statusline", "--print-status"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: failingQuotapus },
          stdin: JSON.stringify(CLAUDE_STATUSLINE_FIXTURE),
        },
      )
      assert.equal(failOpen.status, 0, failOpen.stderr)
      assert.equal(failOpen.stdout.trim(), "Claude 5h: 77% left | week: 59% left")

      // 5. stream-json fails closed (exit 1) on missing events or oversize stream
      const missingEvents = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "stream-json"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: fakeQuotapus },
          stdin: `${JSON.stringify({ type: "assistant", text: "NO_EVENTS_SECRET" })}\n`,
        },
      )
      assert.equal(missingEvents.status, 1)
      assert.equal(missingEvents.stderr.includes("NO_EVENTS_SECRET"), false)

      const oversize = await runCliWithStdin(
        ["quota", "ingest", "--ide", "claude-code", "--format", "stream-json"],
        {
          env: { IDE_ADAPTER_QUOTAPUS_BIN: fakeQuotapus },
          stdin: Buffer.alloc(MAX_STREAM_JSON_STDIN_BYTES + 256, "a"),
        },
      )
      assert.equal(oversize.status, 1)
      assert.match(oversize.stderr, /maximum size/)

      // 6. Usage errors fail loudly (exit 2)
      const missingFormat = await runCliWithStdin(["quota", "ingest", "--ide", "claude-code"])
      assert.equal(missingFormat.status, 2)
      const badPrintStatus = await runCliWithStdin([
        "quota",
        "ingest",
        "--ide",
        "claude-code",
        "--format",
        "stream-json",
        "--print-status",
      ])
      assert.equal(badPrintStatus.status, 2)
      const badIde = await runCliWithStdin(["quota", "status", "--ide", "opencode"])
      assert.equal(badIde.status, 2)

      // Confirm no extra quotapus calls were made on failed stream-json
      assert.equal(existsSync(captureLog), true)
      assert.equal(readFileSync(captureLog, "utf8").trim().split("\n").length, 2)
    } finally {
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
