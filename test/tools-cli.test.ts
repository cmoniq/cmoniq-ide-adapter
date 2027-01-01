import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { isCmoniqToolEnabledForIde, readCmoniqToolsRegistry } from "@cmoniq/cmoniq-config"
import { runCli } from "../src/cli.js"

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

test("WF-AIA-02: ide-adapter tools enable/disable/status manages all 4 scopes without losing custom fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-tools-cli-"))
  try {
    const registryPath = join(dir, "cmoniq-tools.json")
    writeFileSync(
      registryPath,
      JSON.stringify(
        {
          version: 1,
          ides: { opencode: { enabled: true, customNote: "keep-me" } },
          tools: {
            rattorney: {
              package: "@cmoniq/cmoniq-rattorney",
              enabled: true,
              governedBy: "rizzstructions",
              customToolField: 99,
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    )
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }

    // 1. Per-IDE disable + enable
    const dIde = captureCli(["tools", "disable", "--ide", "opencode", "--json"], env)
    assert.equal(dIde.code, 0)
    assert.equal(JSON.parse(dIde.stdout).scope, "ide:opencode")
    let reg = readCmoniqToolsRegistry(registryPath)
    assert.equal(reg.ides?.["opencode"]?.enabled, false)
    assert.equal(reg.ides?.["opencode"]?.["customNote"], "keep-me")
    assert.equal(isCmoniqToolEnabledForIde(reg, { ide: "opencode", tool: "rattorney", env }), false)
    assert.equal(isCmoniqToolEnabledForIde(reg, { ide: "claude-code", tool: "rattorney", env }), true)

    const eIde = captureCli(["tools", "enable", "--ide", "claude-code", "--json"], env)
    assert.equal(eIde.code, 0)
    reg = readCmoniqToolsRegistry(registryPath)
    assert.equal(reg.ides?.["claude-code"]?.enabled, true)

    // 2. Per-tool-per-IDE toggle
    const dToolIde = captureCli(["tools", "disable", "rattorney", "--ide", "codex", "--json"], env)
    assert.equal(dToolIde.code, 0)
    assert.equal(JSON.parse(dToolIde.stdout).scope, "tool:rattorney:ide:codex")
    reg = readCmoniqToolsRegistry(registryPath)
    assert.equal(reg.tools["rattorney"]?.ides?.["codex"], false)
    assert.equal(reg.tools["rattorney"]?.["customToolField"], 99)

    // 3. Per-tool toggle
    const dTool = captureCli(["tools", "disable", "rattorney", "--json"], env)
    assert.equal(dTool.code, 0)
    assert.equal(JSON.parse(dTool.stdout).scope, "tool:rattorney")
    assert.equal(readCmoniqToolsRegistry(registryPath).tools["rattorney"]?.enabled, false)

    const eTool = captureCli(["tools", "enable", "rattorney", "--json"], env)
    assert.equal(eTool.code, 0)
    assert.equal(readCmoniqToolsRegistry(registryPath).tools["rattorney"]?.enabled, true)

    // 4. Global toggle
    const dGlobal = captureCli(["tools", "disable", "--all", "--json"], env)
    assert.equal(dGlobal.code, 0)
    assert.equal(JSON.parse(dGlobal.stdout).scope, "global")
    assert.equal(readCmoniqToolsRegistry(registryPath).enabled, false)

    const eGlobal = captureCli(["tools", "enable", "--json"], env)
    assert.equal(eGlobal.code, 0)
    assert.equal(readCmoniqToolsRegistry(registryPath).enabled, true)

    // Status reflects effective state across IDEs
    const status = captureCli(["tools", "status", "--json"], env)
    assert.equal(status.code, 0)
    const statusDoc = JSON.parse(status.stdout) as {
      globalEnabled: boolean
      ides: Record<string, { enabled: boolean }>
      tools: Array<{ name: string; effectiveByIde: Record<string, boolean> }>
    }
    assert.equal(statusDoc.globalEnabled, true)
    assert.equal(statusDoc.ides["opencode"]?.enabled, false)
    assert.equal(statusDoc.ides["claude-code"]?.enabled, true)
    assert.deepEqual(statusDoc.tools[0]?.effectiveByIde, {
      opencode: false,
      "claude-code": true,
      antigravity: true,
      codex: false,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("WF-AIA-02: ide-adapter tools refuses unknown tool, unknown IDE, and unknown flags without mutating the registry", () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-tools-refuse-"))
  try {
    const registryPath = join(dir, "cmoniq-tools.json")
    const original = JSON.stringify({ version: 1, tools: { rattorney: { enabled: true } } }, null, 2) + "\n"
    writeFileSync(registryPath, original, "utf8")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }

    const missingTool = captureCli(["tools", "disable", "nonexistent"], env)
    assert.equal(missingTool.code, 1)
    assert.match(missingTool.stderr, /not registered/)

    const missingStatus = captureCli(["tools", "status", "nonexistent"], env)
    assert.equal(missingStatus.code, 1)
    assert.match(missingStatus.stderr, /"nonexistent" is not registered.*Registered tools: rattorney\./)
    assert.equal(missingStatus.stdout, "")

    const badIde = captureCli(["tools", "disable", "--ide", "cursor"], env)
    assert.equal(badIde.code, 2)
    assert.match(badIde.stderr, /REFUSED:.*Unknown IDE "cursor"/)

    const badFlag = captureCli(["tools", "status", "--bogus"], env)
    assert.equal(badFlag.code, 2)
    assert.match(badFlag.stderr, /REFUSED:.*Unknown option "--bogus"/)
    assert.match(badFlag.stderr, /Valid options:/)

    const badShortFlag = captureCli(["tools", "disable", "-z"], env)
    assert.equal(badShortFlag.code, 2)
    assert.match(badShortFlag.stderr, /REFUSED:.*Unknown option "-z"/)
    assert.match(badShortFlag.stderr, /Way out:/)

    const badRoot = captureCli(["bogus"], env)
    assert.equal(badRoot.code, 2)
    assert.match(badRoot.stderr, /REFUSED:.*Unknown command "bogus"/)

    assert.equal(readFileSync(registryPath, "utf8"), original)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("TST-AIA-030, WF-AIA-02: tools disable switches every tool off only with --all and no other scope", () => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-tools-all-"))
  try {
    const registryPath = join(dir, "cmoniq-tools.json")
    const original = JSON.stringify({ version: 1, tools: { reqcoon: {}, rattorney: {} } }, null, 2) + "\n"
    writeFileSync(registryPath, original, "utf8")
    const env: NodeJS.ProcessEnv = { CMONIQ_TOOLS_FILE: registryPath }

    for (const scope of [[], ["--json"], ["--all", "rattorney"], ["--all", "--ide", "codex"], ["rattorney", "--ide", "codex", "--all"]]) {
      const refused = captureCli(["tools", "disable", ...scope], env)
      assert.equal(refused.code, 2, scope.join(" "))
      assert.match(refused.stderr, /^REFUSED: /)
      assert.match(refused.stderr, /Registered tools: rattorney, reqcoon\./)
      assert.match(refused.stderr, /ide-adapter tools disable <tool>/)
      assert.match(refused.stderr, /ide-adapter tools disable --all/)
      assert.equal(refused.stdout, "")
      assert.equal(readFileSync(registryPath, "utf8"), original)
    }
    for (const subcommand of ["enable", "status"]) {
      const refused = captureCli(["tools", subcommand, "--all"], env)
      assert.equal(refused.code, 2, subcommand)
      assert.match(refused.stderr, /--all belongs to "ide-adapter tools disable"/)
    }
    assert.equal(readFileSync(registryPath, "utf8"), original)

    assert.equal(captureCli(["tools", "disable", "--all"], env).code, 0)
    const registry = readCmoniqToolsRegistry(registryPath)
    for (const ide of ["opencode", "claude-code", "antigravity", "codex"] as const) {
      for (const tool of ["rattorney", "reqcoon"]) assert.equal(isCmoniqToolEnabledForIde(registry, { ide, tool, env }), false)
    }
    assert.equal(captureCli(["tools", "enable"], env).code, 0)
    assert.equal(readCmoniqToolsRegistry(registryPath).enabled, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
