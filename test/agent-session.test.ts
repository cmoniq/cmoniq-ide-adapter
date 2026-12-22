import assert from "node:assert/strict"
import test from "node:test"
import {
  AGENT_MARK_VARIABLES,
  AGENT_SESSION_VARIABLES,
  agentSessionOf,
  isAgentEnvironment,
} from "../src/index.js"

test("agentSessionOf recognises the session variables of every supported IDE and the hand-off", () => {
  assert.deepEqual(AGENT_SESSION_VARIABLES, [
    "RATTORNEY_SESSION_ID",
    "OPENCODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ID",
    "CODEX_THREAD_ID",
  ])
  assert.deepEqual(AGENT_MARK_VARIABLES, ["CLAUDECODE"])

  assert.equal(agentSessionOf({ RATTORNEY_SESSION_ID: "ses_handoff" }), "ses_handoff")
  assert.equal(agentSessionOf({ OPENCODE_SESSION_ID: "ses_opencode" }), "ses_opencode")
  assert.equal(agentSessionOf({ CLAUDE_CODE_SESSION_ID: "ses_claude" }), "ses_claude")
  assert.equal(agentSessionOf({ CODEX_THREAD_ID: "thread_codex" }), "thread_codex")
  assert.equal(agentSessionOf({ CLAUDE_CODE_SESSION_ID: "  ses_trimmed  " }), "ses_trimmed")
  assert.equal(agentSessionOf({}), "")
})

test("agentSessionOf prefers RATTORNEY_SESSION_ID over an IDE session variable", () => {
  assert.equal(
    agentSessionOf({ RATTORNEY_SESSION_ID: "named", CLAUDE_CODE_SESSION_ID: "ide" }),
    "named",
  )
})

test("isAgentEnvironment recognises both named sessions and sessionless agent marks", () => {
  assert.equal(isAgentEnvironment({}), false)
  assert.equal(isAgentEnvironment({ CLAUDECODE: "   " }), false)
  assert.equal(isAgentEnvironment({ CLAUDECODE: "1" }), true)
  assert.equal(isAgentEnvironment({ CODEX_THREAD_ID: "thread_codex" }), true)
  assert.equal(agentSessionOf({ CLAUDECODE: "1" }), "")
})
