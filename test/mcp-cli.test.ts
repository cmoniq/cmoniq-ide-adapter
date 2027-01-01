import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"
import {
  antigravityMcpFile,
  checkClaudeToolSearchEnv,
  claudeCodeMcpFile,
  codexMcpFile,
  desiredMcpServersForIde,
  mcpLockPath,
  mcpServerWired,
} from "../src/index.js"

function captureCli(argv: readonly string[], env: NodeJS.ProcessEnv): {
  code: number
  stdout: string
  stderr: string
} {
  let stdout = ""
  let stderr = ""
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout += String(chunk)
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr += String(chunk)
    return true
  }) as typeof process.stderr.write
  try {
    const code = runCli(argv, env)
    return { code, stdout, stderr }
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
}

function setupIsolatedEnv(): { dir: string; env: NodeJS.ProcessEnv; registryPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-mcp-"))
  const home = join(dir, "home")
  const xdgConfig = join(home, ".config")
  const codexHome = join(home, ".codex")
  const registryPath = join(xdgConfig, "cmoniq", "cmoniq-tools.json")
  mkdirSync(join(home, ".claude"), { recursive: true })
  mkdirSync(join(home, ".gemini", "config"), { recursive: true })
  mkdirSync(codexHome, { recursive: true })
  mkdirSync(join(xdgConfig, "opencode"), { recursive: true })

  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: xdgConfig,
    CODEX_HOME: codexHome,
    CMONIQ_TOOLS_FILE: registryPath,
    ANTIGRAVITY_WINDOWS_CONFIG_DIR: "",
  }
  return { dir, env, registryPath }
}

test("ide-adapter mcp wire/status/unwire manages Claude Code, Antigravity, Codex, and drift-only OpenCode", () => {
  const { dir, env, registryPath } = setupIsolatedEnv()
  try {
    upsertCmoniqToolEntry(registryPath, "rattorney", {
      package: "@cmoniq/cmoniq-rattorney",
      mcpServer: {
        command: "rattorney",
        args: ["mcp"],
        ideOverrides: {
          "claude-code": {
            alwaysLoad: true,
          },
          codex: {
            args: ["mcp", "--require-session"],
            enabledTools: ["read_request", "validate_request"],
            approvalMode: "approve",
          },
        },
      },
    })
    upsertCmoniqToolEntry(registryPath, "reqcoon", {
      package: "@cmoniq/cmoniq-reqcoon",
      mcpServer: { command: "reqcoon", args: ["mcp", "--readonly"] },
    })
    upsertCmoniqToolEntry(registryPath, "rizzstructions", {
      package: "@cmoniq/cmoniq-rizzstructions",
      mcpServer: { command: "rizzstructions", args: ["mcp"], onlyWhenAbsent: ["rattorney"] },
    })

    // Seed pre-existing user MCP configs to prove unmanaged entries & keys stay intact.
    writeFileSync(
      claudeCodeMcpFile(env),
      JSON.stringify({ theme: "dark", mcpServers: { cloudflare: { type: "http", url: "https://mcp.cloudflare.com/mcp" } } }, null, 2),
      "utf8",
    )
    writeFileSync(
      antigravityMcpFile(env),
      JSON.stringify({ mcpServers: { custom: { command: "my-mcp", args: [] } } }, null, 2),
      "utf8",
    )
    writeFileSync(
      codexMcpFile(env),
      [
        'approval_policy = "on-request"',
        "",
        "[plugins.custom]",
        "enabled = true",
        "",
        "[mcp_servers.cloudflare]",
        'url = "https://mcp.cloudflare.com/mcp"',
        "",
      ].join("\n"),
      "utf8",
    )
    const openCodePath = join(env.XDG_CONFIG_HOME!, "opencode", "opencode.json")
    const originalOpenCode = JSON.stringify({ permissions: [], mcp: { servers: {} } }, null, 2) + "\n"
    writeFileSync(openCodePath, originalOpenCode, "utf8")

    // Dry-run mutates zero files and does not create lockfile.
    const dry = captureCli(["mcp", "wire", "--ide", "claude-code,antigravity,codex,opencode", "--dry-run", "--json"], env)
    assert.equal(dry.code, 0)
    assert.equal(existsSync(mcpLockPath(env)), false)
    assert.equal(mcpServerWired("claude-code", "rattorney", env), false)
    assert.equal(mcpServerWired("codex", "rattorney", env), false)

    // Wire all 4 IDEs: rizzstructions is suppressed because rattorney is active.
    const wire = captureCli(["mcp", "wire", "--ide", "claude-code,antigravity,codex,opencode", "--json"], env)
    assert.equal(wire.code, 0)
    const wirePayload = JSON.parse(wire.stdout) as { owned: string[]; reports: Array<{ ide: string; written: string[]; readOnly?: boolean; drifted?: string[] }> }
    assert.deepEqual(wirePayload.owned, ["rattorney", "reqcoon"])

    // Claude Code wired + user keys preserved.
    assert.equal(mcpServerWired("claude-code", "rattorney", env), true)
    assert.equal(mcpServerWired("claude-code", "reqcoon", env), true)
    assert.equal(mcpServerWired("claude-code", "rizzstructions", env), false)
    const claudeDoc = JSON.parse(readFileSync(claudeCodeMcpFile(env), "utf8")) as { theme: string; mcpServers: Record<string, unknown> }
    assert.equal(claudeDoc.theme, "dark")
    assert.deepEqual(claudeDoc.mcpServers["cloudflare"], { type: "http", url: "https://mcp.cloudflare.com/mcp" })
    assert.deepEqual(claudeDoc.mcpServers["rattorney"], {
      type: "stdio",
      command: "rattorney",
      args: ["mcp"],
      alwaysLoad: true,
    })
    assert.deepEqual(claudeDoc.mcpServers["reqcoon"], { type: "stdio", command: "reqcoon", args: ["mcp", "--readonly"] })

    // Antigravity wired + user server preserved.
    assert.equal(mcpServerWired("antigravity", "rattorney", env), true)
    assert.equal(mcpServerWired("antigravity", "reqcoon", env), true)
    const agDoc = JSON.parse(readFileSync(antigravityMcpFile(env), "utf8")) as { mcpServers: Record<string, unknown> }
    assert.deepEqual(agDoc.mcpServers["custom"], { command: "my-mcp", args: [] })
    assert.deepEqual(agDoc.mcpServers["rattorney"], { command: "rattorney", args: ["mcp"] })

    // Codex wired with override fields + preamble/unmanaged tables preserved.
    assert.equal(mcpServerWired("codex", "rattorney", env), true)
    assert.equal(mcpServerWired("codex", "reqcoon", env), true)
    const codexText = readFileSync(codexMcpFile(env), "utf8")
    assert.match(codexText, /approval_policy = "on-request"/)
    assert.match(codexText, /\[plugins\.custom\]/)
    assert.match(codexText, /\[mcp_servers\.cloudflare\]/)
    assert.match(codexText, /\[mcp_servers\.rattorney\][\s\S]*args = \["mcp", "--require-session"\]/)
    assert.match(codexText, /enabled_tools = \["read_request", "validate_request"\]/)
    assert.match(codexText, /default_tools_approval_mode = "approve"/)

    // OpenCode stays byte-for-byte unchanged and reports drift only.
    assert.equal(readFileSync(openCodePath, "utf8"), originalOpenCode)
    const ocReport = wirePayload.reports.find((r) => r.ide === "opencode")
    assert.equal(ocReport?.readOnly, true)
    assert.deepEqual(ocReport?.drifted, ["rattorney", "reqcoon"])

    // Status reports zero drift for wired IDEs and drift for OpenCode.
    const status = captureCli(["mcp", "status", "--ide", "claude-code,antigravity,codex,opencode", "--json"], env)
    assert.equal(status.code, 0)
    const statusDoc = JSON.parse(status.stdout) as { ides: Array<{ ide: string; drifted: string[] }> }
    assert.deepEqual(statusDoc.ides.find((i) => i.ide === "claude-code")?.drifted, [])
    assert.deepEqual(statusDoc.ides.find((i) => i.ide === "antigravity")?.drifted, [])
    assert.deepEqual(statusDoc.ides.find((i) => i.ide === "codex")?.drifted, [])
    assert.deepEqual(statusDoc.ides.find((i) => i.ide === "opencode")?.drifted, ["rattorney", "reqcoon"])

    // Scoped unwire removes only reqcoon and keeps rattorney + unmanaged user servers.
    const unwireOne = captureCli(["mcp", "unwire", "--ide", "claude-code,codex", "--tool", "reqcoon", "--json"], env)
    assert.equal(unwireOne.code, 0)
    assert.equal(mcpServerWired("claude-code", "reqcoon", env), false)
    assert.equal(mcpServerWired("claude-code", "rattorney", env), true)
    assert.equal(mcpServerWired("codex", "reqcoon", env), false)
    assert.equal(mcpServerWired("codex", "rattorney", env), true)

    // Full unwire removes all owned servers while preserving cloudflare & custom.
    const unwireAll = captureCli(["mcp", "unwire", "--ide", "claude-code,antigravity,codex", "--json"], env)
    assert.equal(unwireAll.code, 0)
    assert.equal(mcpServerWired("claude-code", "rattorney", env), false)
    assert.equal(mcpServerWired("antigravity", "rattorney", env), false)
    assert.equal(mcpServerWired("codex", "rattorney", env), false)
    const claudeAfter = JSON.parse(readFileSync(claudeCodeMcpFile(env), "utf8")) as { mcpServers: Record<string, unknown> }
    assert.deepEqual(Object.keys(claudeAfter.mcpServers), ["cloudflare"])
    assert.match(readFileSync(codexMcpFile(env), "utf8"), /\[mcp_servers\.cloudflare\]/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("onlyWhenAbsent activates rizzstructions MCP when rattorney is disabled and honors per-IDE tool toggles", () => {
  const { dir, env, registryPath } = setupIsolatedEnv()
  try {
    upsertCmoniqToolEntry(registryPath, "rattorney", {
      enabled: false,
      mcpServer: { command: "rattorney", args: ["mcp"] },
    })
    upsertCmoniqToolEntry(registryPath, "rizzstructions", {
      enabled: true,
      ides: { codex: false },
      mcpServer: { command: "rizzstructions", args: ["mcp"], onlyWhenAbsent: ["rattorney"] },
    })

    const claudeDesired = desiredMcpServersForIde("claude-code", env)
    assert.deepEqual(claudeDesired.map((d) => d.name), ["rizzstructions"])
    const codexDesired = desiredMcpServersForIde("codex", env)
    assert.deepEqual(codexDesired, [])

    for (const command of ["plan", "status", "wire"]) {
      const unknownTool = captureCli(["mcp", command, "--ide", "claude-code", "--tool", "nonexistent"], env)
      assert.equal(unknownTool.code, 1, command)
      assert.match(unknownTool.stderr, /"nonexistent" is not registered.*Registered tools: rattorney, rizzstructions\./)
      assert.equal(unknownTool.stdout, "")
    }
    assert.equal(existsSync(mcpLockPath(env)), false)

    const badIde = captureCli(["mcp", "plan", "--ide", "vscode"], env)
    assert.equal(badIde.code, 2)
    assert.match(badIde.stderr, /REFUSED:.*Unknown IDE "vscode"/)

    const badMcpFlag = captureCli(["mcp", "wire", "--bogus"], env)
    assert.equal(badMcpFlag.code, 2)
    assert.match(badMcpFlag.stderr, /REFUSED:.*Unknown option "--bogus"/)
    assert.match(badMcpFlag.stderr, /Valid options:/)
    assert.match(badMcpFlag.stderr, /Way out:/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkClaudeToolSearchEnv and ide-adapter doctor warn when non-Anthropic ANTHROPIC_BASE_URL runs without ENABLE_TOOL_SEARCH=false", () => {
  const { dir, env } = setupIsolatedEnv()
  try {
    // Silent on native Anthropic or unset base URL.
    assert.equal(checkClaudeToolSearchEnv({}), undefined)
    assert.equal(checkClaudeToolSearchEnv({ ANTHROPIC_BASE_URL: "https://api.anthropic.com" }), undefined)
    assert.equal(checkClaudeToolSearchEnv({ ANTHROPIC_BASE_URL: "https://staging.anthropic.com/v1" }), undefined)
    // Silent when non-Anthropic endpoint explicitly sets ENABLE_TOOL_SEARCH=false.
    assert.equal(
      checkClaudeToolSearchEnv({
        ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic",
        ENABLE_TOOL_SEARCH: "false",
      }),
      undefined,
    )
    // Warns when non-Anthropic endpoint omits ENABLE_TOOL_SEARCH or keeps it enabled/auto.
    const warn = checkClaudeToolSearchEnv({ ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic" })
    assert.ok(warn)
    assert.equal(warn.code, "claude-code-non-anthropic-tool-search")
    assert.equal(warn.baseUrl, "https://api.minimax.io/anthropic")
    assert.equal(warn.enableToolSearch, null)
    assert.match(warn.remediation, /ENABLE_TOOL_SEARCH=false/)

    const warnAuto = checkClaudeToolSearchEnv({
      ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic",
      ENABLE_TOOL_SEARCH: "auto",
    })
    assert.ok(warnAuto)
    assert.equal(warnAuto.enableToolSearch, "auto")

    // Surfaced in both `ide-adapter mcp status --json` and `ide-adapter doctor --json`.
    const minimaxEnv = { ...env, ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic" }
    const mcpStatus = captureCli(["mcp", "status", "--ide", "claude-code", "--json"], minimaxEnv)
    assert.equal(mcpStatus.code, 0)
    const mcpDoc = JSON.parse(mcpStatus.stdout) as { warnings: Array<{ code: string }> }
    assert.deepEqual(mcpDoc.warnings.map((w) => w.code), ["claude-code-non-anthropic-tool-search"])

    // `ide-adapter doctor` reports the advisory warning cleanly in both JSON and text forms.
    const emptyHome = mkdtempSync(join(tmpdir(), "ide-adapter-doctor-"))
    try {
      const doctorEnv: NodeJS.ProcessEnv = {
        HOME: emptyHome,
        XDG_CONFIG_HOME: join(emptyHome, ".config"),
        CODEX_HOME: join(emptyHome, ".codex"),
        ANTIGRAVITY_WINDOWS_CONFIG_DIR: "",
        ANTHROPIC_BASE_URL: "https://api.minimax.io/anthropic",
      }
      const docJson = captureCli(["doctor", "--json"], doctorEnv)
      assert.equal(docJson.code, 0)
      const parsed = JSON.parse(docJson.stdout) as { ok: boolean; warnings: Array<{ code: string }> }
      assert.equal(parsed.ok, true)
      assert.deepEqual(parsed.warnings.map((w) => w.code), ["claude-code-non-anthropic-tool-search"])

      const docText = captureCli(["doctor"], doctorEnv)
      assert.equal(docText.code, 0)
      assert.match(docText.stdout, /claude-code-non-anthropic-tool-search/)
      assert.match(docText.stdout, /ENABLE_TOOL_SEARCH=false/)

      const cleanDoc = captureCli(["doctor", "--json"], { ...doctorEnv, ENABLE_TOOL_SEARCH: "false" })
      assert.equal(cleanDoc.code, 0)
      assert.deepEqual((JSON.parse(cleanDoc.stdout) as { warnings: unknown[] }).warnings, [])
    } finally {
      rmSync(emptyHome, { recursive: true, force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("checkClaudeToolSearchEnv resolves loopback squirrelevant proxy upstreams before warning", () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-squirrelevant-"))
  try {
    const sqCfgPath = join(dir, "squirrelevant.json")
    writeFileSync(
      sqCfgPath,
      JSON.stringify({
        port: 8792,
        nextHops: {
          "/v1/messages": "https://api.minimax.io/anthropic",
        },
        upstreams: {
          anthropic: "https://api.anthropic.com",
          minimax: "https://api.minimax.io/anthropic",
        },
      }),
      "utf8",
    )

    // Loopback squirrelevant `/anthropic` forwards to real api.anthropic.com -> zero warning.
    assert.equal(
      checkClaudeToolSearchEnv({
        SQUIRRELEVANT_CONFIG: sqCfgPath,
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8792/anthropic",
      }),
      undefined,
    )
    assert.equal(
      checkClaudeToolSearchEnv({
        SQUIRRELEVANT_CONFIG: sqCfgPath,
        ANTHROPIC_BASE_URL: "http://localhost:8792/anthropic/",
      }),
      undefined,
    )

    // Loopback squirrelevant `/minimax` forwards to api.minimax.io -> warns and names upstream.
    const minimaxWarn = checkClaudeToolSearchEnv({
      SQUIRRELEVANT_CONFIG: sqCfgPath,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8792/minimax",
    })
    assert.ok(minimaxWarn)
    assert.equal(minimaxWarn.code, "claude-code-non-anthropic-tool-search")
    assert.match(minimaxWarn.message, /api\.minimax\.io/)

    // Bare loopback squirrelevant uses nextHops["/v1/messages"] (MiniMax) -> warns.
    const bareWarn = checkClaudeToolSearchEnv({
      SQUIRRELEVANT_CONFIG: sqCfgPath,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:8792",
    })
    assert.ok(bareWarn)
    assert.match(bareWarn.message, /api\.minimax\.io/)

    // Unknown loopback port does not match squirrelevant -> fail-closed warning.
    const otherPortWarn = checkClaudeToolSearchEnv({
      SQUIRRELEVANT_CONFIG: sqCfgPath,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:9999/anthropic",
    })
    assert.ok(otherPortWarn)

    // Explicit ENABLE_TOOL_SEARCH=false silences non-Anthropic loopback route.
    assert.equal(
      checkClaudeToolSearchEnv({
        SQUIRRELEVANT_CONFIG: sqCfgPath,
        ANTHROPIC_BASE_URL: "http://127.0.0.1:8792/minimax",
        ENABLE_TOOL_SEARCH: "false",
      }),
      undefined,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("mcp unwire --tool keeps a server of the user and still removes a recorded server that left the registry", () => {
  const { dir, env, registryPath } = setupIsolatedEnv()
  try {
    upsertCmoniqToolEntry(registryPath, "rattorney", { mcpServer: { command: "rattorney", args: ["mcp"] } })
    upsertCmoniqToolEntry(registryPath, "no-server", {})
    const claudeFile = claudeCodeMcpFile(env)
    writeFileSync(claudeFile, JSON.stringify({ mcpServers: { "my-own": { command: "mine" }, "no-server": { command: "mine" } } }), "utf8")
    writeFileSync(codexMcpFile(env), '[mcp_servers.my-own]\ncommand = "mine"\n', "utf8")
    assert.equal(captureCli(["mcp", "wire", "--ide", "claude-code,codex"], env).code, 0)
    const files = [claudeFile, codexMcpFile(env), mcpLockPath(env)]
    const before = files.map((file) => readFileSync(file, "utf8"))

    for (const name of ["my-own", "no-server"]) {
      const refused = captureCli(["mcp", "unwire", "--ide", "claude-code,codex", "--tool", name], env)
      assert.equal(refused.code, 1, name)
      assert.ok(refused.stderr.includes(`"${name}"`), refused.stderr)
      assert.match(refused.stderr, /Removable servers: rattorney\./)
      assert.equal(refused.stdout, "")
      assert.deepEqual(files.map((file) => readFileSync(file, "utf8")), before)
    }

    writeFileSync(registryPath, JSON.stringify({ version: 1, tools: {} }), "utf8")
    assert.equal(captureCli(["mcp", "unwire", "--ide", "claude-code,codex", "--tool", "rattorney"], env).code, 0)
    assert.equal(mcpServerWired("claude-code", "rattorney", env), false)
    assert.equal(mcpServerWired("codex", "rattorney", env), false)
    assert.equal(mcpServerWired("claude-code", "my-own", env), true)
    assert.equal(mcpServerWired("codex", "my-own", env), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
