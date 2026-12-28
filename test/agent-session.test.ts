import assert from "node:assert/strict"
import test from "node:test"
import {
  AGENT_MARK_VARIABLES,
  AGENT_SESSION_VARIABLES,
  agentSessionOf,
  detectAgenticIde,
  formatUnknownSessionInstruction,
  isAgentEnvironment,
  resolveCommandSession,
} from "../src/index.js"
import { FORWARDED_ENV_KEYS } from "../src/hook-daemon/protocol.js"

test("agentSessionOf recognises the session variables of every supported IDE and the hand-off", () => {
  assert.deepEqual(AGENT_SESSION_VARIABLES, [
    "RATTORNEY_SESSION_ID",
    "OPENCODE_SESSION_ID",
    "CLAUDE_CODE_SESSION_ID",
    "ANTIGRAVITY_CONVERSATION_ID",
    "CODEX_THREAD_ID",
  ])
  assert.deepEqual(AGENT_MARK_VARIABLES, ["CLAUDECODE", "ANTIGRAVITY_AGENT"])

  assert.equal(agentSessionOf({ RATTORNEY_SESSION_ID: "ses_handoff" }), "ses_handoff")
  assert.equal(agentSessionOf({ OPENCODE_SESSION_ID: "ses_opencode" }), "ses_opencode")
  assert.equal(agentSessionOf({ CLAUDE_CODE_SESSION_ID: "ses_claude" }), "ses_claude")
  assert.equal(agentSessionOf({ ANTIGRAVITY_CONVERSATION_ID: "conv_agy" }), "conv_agy")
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
  assert.equal(isAgentEnvironment({ ANTIGRAVITY_AGENT: "1" }), true)
  assert.equal(isAgentEnvironment({ ANTIGRAVITY_CONVERSATION_ID: "conv_agy" }), true)
  assert.equal(isAgentEnvironment({ CODEX_THREAD_ID: "thread_codex" }), true)
  assert.equal(agentSessionOf({ CLAUDECODE: "1" }), "")
  assert.equal(agentSessionOf({ ANTIGRAVITY_AGENT: "1" }), "")
})

test("SRQ-AIA-012: detectAgenticIde resolves all four agentic IDEs from env and process ancestry", () => {
  assert.equal(detectAgenticIde({ OPENCODE_SESSION_ID: "ses_1" }), "opencode")
  assert.equal(detectAgenticIde({ CLAUDE_CODE_SESSION_ID: "ses_2" }), "claude-code")
  assert.equal(detectAgenticIde({ CLAUDECODE: "1" }), "claude-code")
  assert.equal(detectAgenticIde({ ANTIGRAVITY_CONVERSATION_ID: "conv_3" }), "antigravity")
  assert.equal(detectAgenticIde({ ANTIGRAVITY_AGENT: "1" }), "antigravity")
  assert.equal(detectAgenticIde({ CODEX_THREAD_ID: "thread_4" }), "codex")
  assert.equal(detectAgenticIde({ RATTORNEY_PROGRAM: "antigravity" }), "antigravity")
  assert.equal(detectAgenticIde({ CMONIQ_IDE: "codex" }), "codex")
  assert.equal(detectAgenticIde({}), undefined)

  // Process ancestry fallback when injectable resolveIdePid reports a match.
  assert.equal(
    detectAgenticIde({}, { resolveIdePid: (ide) => (ide === "antigravity" ? 4242 : undefined) }),
    "antigravity",
  )
})

test("SRQ-AIA-012: resolveCommandSession returns sessionId and agenticIde for env, explicit, and worktree", () => {
  // Shell command / MCP call inside Antigravity
  assert.deepEqual(
    resolveCommandSession({
      env: { ANTIGRAVITY_CONVERSATION_ID: "conv-123", ANTIGRAVITY_AGENT: "1" },
    }),
    { ok: true, sessionId: "conv-123", agenticIde: "antigravity", source: "env" },
  )

  // Hand-off RATTORNEY_SESSION_ID paired with IDE variable keeps both sessionId and agenticIde
  assert.deepEqual(
    resolveCommandSession({
      env: { RATTORNEY_SESSION_ID: "ses_override", CLAUDE_CODE_SESSION_ID: "ses_cc" },
    }),
    { ok: true, sessionId: "ses_override", agenticIde: "claude-code", source: "env" },
  )

  // Explicit MCP/CLI session argument wins and preserves detected agenticIde
  assert.deepEqual(
    resolveCommandSession({
      env: { OPENCODE_SESSION_ID: "ses_env" },
      explicitSession: "ses_arg",
    }),
    { ok: true, sessionId: "ses_arg", agenticIde: "opencode", source: "explicit" },
  )

  // Worktree branch disambiguation (`session/<slug>`) when env has no session id
  assert.deepEqual(
    resolveCommandSession({
      env: { ANTIGRAVITY_AGENT: "1" },
      cwd: "/tmp/repo-wt",
      readBranch: () => "session/abc-123",
    }),
    { ok: true, sessionId: "abc-123", agenticIde: "antigravity", source: "worktree" },
  )

  // Shared primary checkout (`main`) refuses to guess and returns an explicit instruction
  const shared = resolveCommandSession({
    env: { CLAUDECODE: "1" },
    cwd: "/tmp/repo-main",
    readBranch: () => "main",
    commandHint: "rattorney request reading --session <session-id>",
  })
  assert.equal(shared.ok, false)
  if (!shared.ok) {
    assert.equal(shared.agenticIde, "claude-code")
    assert.match(shared.instruction, /rattorney request reading --session <session-id>/)
  }

  // Plain unknown session instruction default
  const unknown = resolveCommandSession({ env: {} })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.agenticIde, undefined)
    assert.equal(unknown.instruction, formatUnknownSessionInstruction())
    assert.match(unknown.instruction, /--session <session-id>/)
  }
})

test("SRQ-AIA-012: resolveCommandSession returns both sessionId and agenticIde across all four IDEs for shell and MCP calls", () => {
  const cases = [
    { ide: "opencode" as const, env: { OPENCODE_SESSION_ID: "ses_oc" }, expectedSession: "ses_oc" },
    {
      ide: "claude-code" as const,
      env: { RATTORNEY_SESSION_ID: "ses_cc", RATTORNEY_PROGRAM: "claude-code" },
      expectedSession: "ses_cc",
    },
    { ide: "codex" as const, env: { CODEX_THREAD_ID: "thread_cx" }, expectedSession: "thread_cx" },
    {
      ide: "antigravity" as const,
      env: { ANTIGRAVITY_CONVERSATION_ID: "conv_ag" },
      expectedSession: "conv_ag",
    },
  ]

  for (const entry of cases) {
    const shellResult = resolveCommandSession({ env: entry.env })
    assert.deepEqual(shellResult, {
      ok: true,
      sessionId: entry.expectedSession,
      agenticIde: entry.ide,
      source: "env",
    })

    const mcpResult = resolveCommandSession({
      env: entry.env,
      explicitSession: entry.expectedSession,
    })
    assert.deepEqual(mcpResult, {
      ok: true,
      sessionId: entry.expectedSession,
      agenticIde: entry.ide,
      source: "explicit",
    })
  }
})

test("SRQ-AIA-012: RATTORNEY_SESSION_ID-only headless/non-IDE env resolves sessionId without breaking, and uses process ancestry when running inside an IDE", () => {
  // Headless batch worker (e.g. taskybara) or plain terminal sets RATTORNEY_SESSION_ID without IDE vars.
  const headless = resolveCommandSession({
    env: { RATTORNEY_SESSION_ID: "ses_taskybara-123" },
  })
  assert.deepEqual(headless, {
    ok: true,
    sessionId: "ses_taskybara-123",
    source: "env",
  })
  assert.equal("agenticIde" in headless, false)

  // Plain terminal --session without any IDE also succeeds with agenticIde omitted.
  const plainCli = resolveCommandSession({
    env: {},
    explicitSession: "ses_cli_manual",
  })
  assert.deepEqual(plainCli, {
    ok: true,
    sessionId: "ses_cli_manual",
    source: "explicit",
  })
  assert.equal("agenticIde" in plainCli, false)

  // When running inside an agentic IDE whose env vars were stripped, process ancestry still recovers agenticIde.
  const recovered = resolveCommandSession({
    env: { RATTORNEY_SESSION_ID: "ses_stripped" },
    resolveIdePid: (ide) => (ide === "claude-code" ? 9001 : undefined),
  })
  assert.deepEqual(recovered, {
    ok: true,
    sessionId: "ses_stripped",
    agenticIde: "claude-code",
    source: "env",
  })

  // Hook daemon forwards both session id and explicit IDE override variables.
  assert.ok(FORWARDED_ENV_KEYS.includes("RATTORNEY_SESSION_ID"))
  assert.ok(FORWARDED_ENV_KEYS.includes("RATTORNEY_PROGRAM"))
  assert.ok(FORWARDED_ENV_KEYS.includes("CMONIQ_IDE"))
})
