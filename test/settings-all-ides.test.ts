import assert from "node:assert/strict"
import test from "node:test"

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { claudeCodeDrift, claudeCodeRule, mergeClaudeCodeFile } from "../src/settings/claude-code.js"
import {
  codexApprovalPolicy,
  codexDrift,
  codexPatternTokens,
  codexPrefixRule,
  codexSandboxMode,
  mergeCodexFiles,
  mergeCodexTopLevelKey,
} from "../src/settings/codex.js"
import { openCodeDrift, openCodePermission } from "../src/settings/opencode.js"
import { runCli } from "../src/cli.js"

test("Claude Code translates command and mcp entries and merges without touching unmanaged keys", () => {
  assert.equal(claudeCodeRule({ kind: "command", resource: "*", effect: "allow" }), "Bash(*)")
  assert.equal(claudeCodeRule({ kind: "command", resource: "git push --force*", effect: "ask" }), "Bash(git push --force*)")
  assert.equal(claudeCodeRule({ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }), "mcp__rattorney__read_request")

  const home = mkdtempSync(join(tmpdir(), "ide-adapter-claude-"))
  try {
    const path = join(home, "settings.json")
    writeFileSync(
      path,
      JSON.stringify({ theme: "dark", permissions: { allow: ["Bash(ls)"] } }, null, 2),
      "utf8",
    )

    const report = mergeClaudeCodeFile(
      path,
      [
        { kind: "command", resource: "*", effect: "allow" },
        { kind: "command", resource: "sudo *", effect: "ask" },
      ],
      [],
    )
    assert.deepEqual(report.written, ["Bash(*)", "Bash(sudo *)"])

    const document = JSON.parse(readFileSync(path, "utf8")) as {
      theme: string
      permissions: { allow: string[]; ask: string[]; deny: string[] }
    }
    assert.equal(document.theme, "dark")
    assert.deepEqual(document.permissions.allow, ["Bash(ls)", "Bash(*)"])
    assert.deepEqual(document.permissions.ask, ["Bash(sudo *)"])
    assert.deepEqual(
      claudeCodeDrift(path, [
        { kind: "command", resource: "*", effect: "allow" },
        { kind: "command", resource: "sudo *", effect: "ask" },
      ]),
      [],
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("OpenCode translates command entries to shell rules and detects drift without mutating", () => {
  assert.deepEqual(openCodePermission({ kind: "command", resource: "sudo *", effect: "ask" }), {
    action: "shell",
    resource: "sudo *",
    effect: "ask",
  })
  assert.equal(openCodePermission({ kind: "mcp", resource: "rattorney/read_request", effect: "allow" }), undefined)

  const home = mkdtempSync(join(tmpdir(), "ide-adapter-opencode-"))
  try {
    const path = join(home, "opencode.json")
    writeFileSync(
      path,
      JSON.stringify({
        permissions: [
          { action: "subagent", resource: "*", effect: "deny" },
          { action: "shell", resource: "*", effect: "allow" },
        ],
      }),
      "utf8",
    )

    const drift = openCodeDrift(path, [
      { kind: "command", resource: "*", effect: "allow" },
      { kind: "command", resource: "sudo *", effect: "ask" },
      { kind: "mcp", resource: "rattorney/read_request", effect: "allow" },
    ])
    assert.deepEqual(drift, [{ action: "shell", resource: "sudo *", effect: "ask" }])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("Codex writes prefix_rule file and merges approval_policy without touching tables", () => {
  assert.deepEqual(codexPatternTokens("git push --force*"), ["git", "push", "--force"])
  assert.deepEqual(codexPatternTokens("sudo *"), ["sudo"])
  assert.equal(
    codexPrefixRule({ kind: "command", resource: "sudo *", effect: "ask" }),
    'prefix_rule(pattern = ["sudo"], decision = "prompt")',
  )
  assert.equal(codexPrefixRule({ kind: "command", resource: "*", effect: "allow" }), undefined)
  assert.equal(
    codexApprovalPolicy([
      { kind: "command", resource: "*", effect: "allow" },
      { kind: "command", resource: "sudo *", effect: "ask" },
    ]),
    "on-request",
  )
  assert.equal(codexApprovalPolicy([{ kind: "command", resource: "*", effect: "allow" }]), "never")
  assert.equal(codexSandboxMode([{ kind: "command", resource: "*", effect: "allow" }]), "danger-full-access")
  assert.equal(codexSandboxMode([{ kind: "command", resource: "sudo *", effect: "ask" }]), undefined)

  const mergedToml = mergeCodexTopLevelKey(
    'model = "gpt-5"\n\n[mcp_servers.rattorney]\ncommand = "rattorney"\n',
    "approval_policy",
    "on-request",
  )
  assert.ok(mergedToml.includes('approval_policy = "on-request"'))
  assert.ok(mergedToml.includes('[mcp_servers.rattorney]\ncommand = "rattorney"'))

  const home = mkdtempSync(join(tmpdir(), "ide-adapter-codex-"))
  try {
    const files = { config: join(home, "config.toml"), rules: join(home, "rules", "cmoniq.rules") }
    writeFileSync(files.config, '[plugins."cmoniq-ide-adapter@cmoniq"]\nenabled = true\n', "utf8")
    const entries = [
      { kind: "command" as const, resource: "*", effect: "allow" as const },
      { kind: "command" as const, resource: "sudo *", effect: "ask" as const },
    ]
    const report = mergeCodexFiles(files, entries)
    assert.equal(report.rulesCount, 1)
    assert.equal(report.approvalPolicy, "on-request")
    assert.equal(report.sandboxMode, "danger-full-access")
    assert.deepEqual(codexDrift(files, entries), [])
    const configText = readFileSync(files.config, "utf8")
    assert.ok(configText.includes('sandbox_mode = "danger-full-access"'))
    assert.ok(configText.includes('[plugins."cmoniq-ide-adapter@cmoniq"]\nenabled = true'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("WF-AIA-01: settings approve rolls out across Antigravity, Claude Code, Codex and reports OpenCode", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-all-"))
  try {
    const configDir = join(home, ".config", "cmoniq")
    mkdirSync(configDir, { recursive: true })
    writeFileSync(
      join(configDir, "agent-settings.json"),
      JSON.stringify({
        entries: [
          { kind: "command", resource: "*", effect: "allow" },
          { kind: "command", resource: "sudo *", effect: "ask" },
        ],
      }),
      "utf8",
    )
    const ocDir = join(home, ".config", "opencode")
    mkdirSync(ocDir, { recursive: true })
    writeFileSync(
      join(ocDir, "opencode.json"),
      JSON.stringify({
        permissions: [
          { action: "shell", resource: "*", effect: "allow" },
          { action: "shell", resource: "sudo *", effect: "ask" },
        ],
      }),
      "utf8",
    )

    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }
    assert.equal(runCli(["settings", "approve"], env), 0)
    assert.equal(runCli(["settings", "status"], env), 0)

    const agyCli = JSON.parse(readFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), "utf8")) as {
      permissions: { allow: string[]; ask: string[] }
    }
    assert.deepEqual(agyCli.permissions.allow, ["command(*)"])
    assert.deepEqual(agyCli.permissions.ask, ["command(sudo *)"])

    const claude = JSON.parse(readFileSync(join(home, ".claude", "settings.json"), "utf8")) as {
      permissions: { allow: string[]; ask: string[] }
    }
    assert.deepEqual(claude.permissions.allow, ["Bash(*)"])
    assert.deepEqual(claude.permissions.ask, ["Bash(sudo *)"])

    const codexRules = readFileSync(join(home, ".codex", "rules", "cmoniq.rules"), "utf8")
    assert.ok(codexRules.includes('prefix_rule(pattern = ["sudo"], decision = "prompt")'))
    const codexConfig = readFileSync(join(home, ".codex", "config.toml"), "utf8")
    assert.ok(codexConfig.includes('approval_policy = "on-request"'))
    assert.ok(codexConfig.includes('sandbox_mode = "danger-full-access"'))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("CLI prints usage and exits 0 on --help without side effects, and refuses unknown subcommands", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-help-"))
  try {
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }
    assert.equal(runCli(["--help"], env), 0)
    assert.equal(runCli(["--version"], env), 0)
    assert.equal(runCli(["-V"], env), 0)
    assert.equal(runCli(["settings", "--help"], env), 0)
    assert.equal(runCli(["settings", "approve", "--help"], env), 0)
    assert.equal(runCli(["settings", "approve", "--dry-run"], env), 2)
    assert.equal(runCli(["settings", "bogus", "--help"], env), 2)
    assert.equal(runCli(["bogus", "--help"], env), 2)
    assert.equal(runCli(["--version", "--bogus"], env), 2)
    assert.throws(() => readFileSync(join(home, ".claude", "settings.json"), "utf8"))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("WF-AIA-01: settings status and plan name every entry that the next approval retires", () => {
  const home = mkdtempSync(join(tmpdir(), "ide-adapter-retired-"))
  const write = process.stdout.write.bind(process.stdout)
  const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") }
  const outputOf = (command: string): string => {
    let written = ""
    process.stdout.write = ((chunk: string | Uint8Array) => {
      written += String(chunk)
      return true
    }) as typeof process.stdout.write
    try {
      assert.equal(runCli(["settings", command], env), 0)
    } finally {
      process.stdout.write = write
    }
    return written
  }
  try {
    const configDir = join(home, ".config", "cmoniq")
    mkdirSync(configDir, { recursive: true })
    const personalFile = join(configDir, "agent-settings.json")
    const kept = { kind: "command", resource: "kept-command", effect: "allow" }
    const retired = { kind: "command", resource: "retired-command", effect: "ask" }
    writeFileSync(personalFile, JSON.stringify({ entries: [kept, retired] }), "utf8")
    outputOf("approve")
    writeFileSync(personalFile, JSON.stringify({ entries: [kept] }), "utf8")

    for (const command of ["status", "plan"]) {
      const lines = outputOf(command).split("\n").filter((line) => line.includes("retired-command"))
      assert.deepEqual(lines, ["  - ask command(retired-command)"], command)
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
