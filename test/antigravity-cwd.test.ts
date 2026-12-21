/**
 * Tests that Antigravity and Claude Code adapters forward `cwd` on prompt, tool.before,
 * and tool.after events so short-lived hook processes bind tools to the workspace repo.
 */

import assert from "node:assert/strict"
import { test } from "node:test"
import { translateAntigravityPayload } from "../src/adapters/antigravity-translate.js"
import { translateClaudeCodePayload } from "../src/adapters/claude-code-translate.js"

test("Antigravity adapter preserves cwd on prompt, tool.before, and tool.after", () => {
  const promptRes = translateAntigravityPayload({
    hookEventName: "PreInvocation",
    conversationId: "conv-1",
    invocationNum: 0,
    lastUserInput: "fix cwd",
    cwd: "/workspace/project",
  })
  assert.equal(promptRes.ok, true)
  if (!promptRes.ok || !promptRes.event || promptRes.event.kind !== "prompt") assert.fail("expected prompt event")
  assert.equal(promptRes.event.cwd, "/workspace/project")

  const beforeRes = translateAntigravityPayload({
    hookEventName: "PreToolUse",
    conversationId: "conv-1",
    cwd: "/workspace/project",
    toolCall: { name: "edit_file", args: { Path: "/workspace/project/a.ts" } },
  })
  assert.equal(beforeRes.ok, true)
  if (!beforeRes.ok || !beforeRes.event || beforeRes.event.kind !== "tool.before") assert.fail("expected tool.before")
  assert.equal(beforeRes.event.cwd, "/workspace/project")

  const afterRes = translateAntigravityPayload({
    hookEventName: "PostToolUse",
    conversationId: "conv-1",
    cwd: "/workspace/project",
    toolCall: { name: "edit_file", args: { Path: "/workspace/project/a.ts" } },
    result: "ok",
  })
  assert.equal(afterRes.ok, true)
  if (!afterRes.ok || !afterRes.event || afterRes.event.kind !== "tool.after") assert.fail("expected tool.after")
  assert.equal(afterRes.event.cwd, "/workspace/project")
})

test("Claude Code adapter preserves cwd on prompt, tool.before, and tool.after", () => {
  const promptRes = translateClaudeCodePayload({
    hook_event_name: "UserPromptSubmit",
    session_id: "sess-1",
    prompt: "fix cwd",
    cwd: "/workspace/project",
  })
  assert.equal(promptRes.ok, true)
  if (!promptRes.ok || !promptRes.event || promptRes.event.kind !== "prompt") assert.fail("expected prompt event")
  assert.equal(promptRes.event.cwd, "/workspace/project")

  const beforeRes = translateClaudeCodePayload({
    hook_event_name: "PreToolUse",
    session_id: "sess-1",
    tool_name: "Edit",
    tool_input: { file_path: "/workspace/project/a.ts" },
    cwd: "/workspace/project",
  })
  assert.equal(beforeRes.ok, true)
  if (!beforeRes.ok || !beforeRes.event || beforeRes.event.kind !== "tool.before") assert.fail("expected tool.before")
  assert.equal(beforeRes.event.cwd, "/workspace/project")

  const afterRes = translateClaudeCodePayload({
    hook_event_name: "PostToolUse",
    session_id: "sess-1",
    tool_name: "Edit",
    tool_input: { file_path: "/workspace/project/a.ts" },
    tool_response: "ok",
    cwd: "/workspace/project",
  })
  assert.equal(afterRes.ok, true)
  if (!afterRes.ok || !afterRes.event || afterRes.event.kind !== "tool.after") assert.fail("expected tool.after")
  assert.equal(afterRes.event.cwd, "/workspace/project")
})
