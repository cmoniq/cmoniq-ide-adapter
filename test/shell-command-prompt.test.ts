import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test, type TestContext } from "node:test"
import { translateClaudeCodePayload } from "../src/adapters/claude-code.js"
import type { PromptEvent, ToolBeforeEvent } from "../src/events.js"
import { readClaudeCodePayload } from "./payloads.js"

/**
 * The command that the developer runs with the `!` prefix in Claude Code (SRQ-AIA-016).
 *
 * Claude Code calls no hook for it. The transcript holds the command, and the next tool call
 * of the agent carries the same prompt id.
 */

const PROMPT_ID = "9a3ce8e6-cf51-42dc-a9f1-229aaba164a9"

/** The row Claude Code 2.1.358 writes for a command of the developer. */
function commandRow(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    isSidechain: false,
    promptId: PROMPT_ID,
    type: "user",
    message: { role: "user", content: "<bash-input> cp a.html b.html && ls</bash-input>" },
    ...fields,
  }
}

const OUTPUT_ROW = {
  isSidechain: false,
  promptId: PROMPT_ID,
  type: "user",
  message: { role: "user", content: "<bash-stdout>b.html</bash-stdout><bash-stderr></bash-stderr>" },
}

/** The event of a tool call whose session has a transcript with the rows. */
function toolCallAfter(t: TestContext, rows: readonly unknown[]): ToolBeforeEvent {
  const dir = mkdtempSync(join(tmpdir(), "cc-transcript-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const transcript = join(dir, "session.jsonl")
  writeFileSync(transcript, rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n") + "\n")
  return toolCallWith(transcript)
}

function toolCallWith(transcript: string): ToolBeforeEvent {
  const translation = translateClaudeCodePayload({
    ...readClaudeCodePayload("tool-before-bash.json"),
    prompt_id: PROMPT_ID,
    transcript_path: transcript,
  })
  ok(translation.ok && translation.event?.kind === "tool.before")
  return translation.event
}

test("the tool call after a command of the developer carries the command as a prompt (SRQ-AIA-016)", (t) => {
  const event = toolCallAfter(t, [commandRow(), OUTPUT_ROW])
  const prompt = event.shellCommandPrompt as PromptEvent
  strictEqual(prompt.kind, "prompt")
  strictEqual(prompt.prompt, "! cp a.html b.html && ls")
  strictEqual(prompt.origin, "user")
  deepStrictEqual(prompt.marks, ["transcript:bash-input"])
  strictEqual(prompt.promptId, PROMPT_ID)
  strictEqual(prompt.sessionId, event.sessionId)
  strictEqual(prompt.cwd, event.cwd)
  deepStrictEqual(prompt.sources.prompt, { ide: "claude-code", field: "transcript.message.content" })
  deepStrictEqual(prompt.ideDetails, {}, "the tool call of the agent is no part of the prompt")
})

test("a command is found behind a long transcript and a cut first line (SRQ-AIA-016)", (t) => {
  const long = { type: "assistant", message: { content: "x".repeat(5 * 1024 * 1024) } }
  const event = toolCallAfter(t, [long, commandRow(), OUTPUT_ROW])
  strictEqual(event.shellCommandPrompt?.prompt, "! cp a.html b.html && ls")
})

const NO_COMMAND: ReadonlyArray<{ readonly name: string; readonly rows: readonly unknown[] }> = [
  { name: "a typed prompt", rows: [commandRow({ message: { role: "user", content: "copy the file" } })] },
  { name: "a command of an earlier prompt", rows: [commandRow({ promptId: "another-prompt" })] },
  { name: "a command in a subagent", rows: [commandRow({ isSidechain: true })] },
  {
    name: "a tool result that shows a command",
    rows: [commandRow({ message: { role: "user", content: [{ type: "tool_result", content: "<bash-input>rm x</bash-input>" }] } })],
  },
  { name: "an answer of the agent that quotes a command", rows: [commandRow({ type: "assistant" })] },
  { name: "an empty command", rows: [commandRow({ message: { role: "user", content: "<bash-input>  </bash-input>" } })] },
  { name: "a broken row", rows: [`{"promptId":"${PROMPT_ID}","type":"user","message":{"content":"<bash-input>ls`] },
]

for (const { name, rows } of NO_COMMAND) {
  test(`${name} is no command of the developer (SRQ-AIA-016)`, (t) => {
    const event = toolCallAfter(t, rows)
    ok(!("shellCommandPrompt" in event))
  })
}

test("a tool call without a readable transcript stays a tool call (SRQ-AIA-016)", () => {
  const event = toolCallWith(join(tmpdir(), "no-such-folder", "no-such-transcript.jsonl"))
  strictEqual(event.tool, "Bash")
  ok(!("shellCommandPrompt" in event))
})
