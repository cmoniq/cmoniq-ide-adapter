import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { upsertCmoniqToolEntry } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"
import {
  antigravityMcpFile,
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
    assert.deepEqual(claudeDoc.mcpServers["rattorney"], { type: "stdio", command: "rattorney", args: ["mcp"] })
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

    const badIde = captureCli(["mcp", "plan", "--ide", "vscode"], env)
    assert.equal(badIde.code, 1)
    assert.match(badIde.stderr, /Unknown IDE "vscode"/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
