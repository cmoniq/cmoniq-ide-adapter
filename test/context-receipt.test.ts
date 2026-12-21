import test from "node:test"
import assert from "node:assert/strict"
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCodexAdapter } from "../src/adapters/codex.js"
import { runHook } from "../src/runner.js"

test("Codex confirms only exact later developer messages and distinguishes truncation", async t => {
  const dir = mkdtempSync(join(tmpdir(), "codex-receipt-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, "sessions"))
  const file = join(dir, "sessions", "rollout-test-one.jsonl")
  const env = { CODEX_HOME: dir, XDG_STATE_HOME: dir }
  const payload = { hook_event_name: "UserPromptSubmit", session_id: "one", transcript_path: file, prompt: "go" }
  const text = "Private instruction cmon-rizzstructions-0123456789ab.\nUse the whole text."
  const append = (role: string, value: string) => appendFileSync(file, JSON.stringify({
    type: "response_item", payload: { type: "message", role, content: [{ type: "input_text", text: value }] },
  }) + "\n")
  writeFileSync(file, "")
  append("developer", text)
  const run = async () => runHook({ adapter: createCodexAdapter(env), payload,
    tools: [{ id: "fixture", handle: () => [{ kind: "say", text }] }] })
  const check = () => createCodexAdapter(env).translate(payload)
  const receipt = () => readFileSync(join(dir, "ide-adapter/codex-receipts/one.json"), "utf8")
  const result = await run()
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.additionalContext, text)
  append("user", text)
  check()
  assert.equal(JSON.parse(receipt()).pending.length, 1)
  append("developer", text)
  check()
  assert.equal(JSON.parse(receipt()).last.status, "confirmed")
  assert.equal(JSON.parse(receipt()).pending.length, 0)
  await run()
  append("developer", "Warning: truncated output\n" + text.slice(0, 45))
  check()
  assert.equal(JSON.parse(receipt()).pending.length, 1)
  append("developer", "Warning: truncated output\n" + text.split("\n")[0])
  check()
  assert.equal(JSON.parse(receipt()).last.status, "truncated")
  assert.equal(JSON.parse(receipt()).pending.length, 0)
  assert.ok(!receipt().includes("Private instruction"))
  assert.ok(!receipt().includes("0123456789ab"))
})
