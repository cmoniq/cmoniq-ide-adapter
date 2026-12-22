import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import {
  AGENTIC_IDES,
  inspectIdePlugins,
  installIdePlugin,
  pluginAreaDir,
  pluginSlotRoot,
  uninstallIdePlugin,
} from "../src/index.js"

/** Tests for uninstallIdePlugin across all four agentic IDEs (SRQ-AIA-009). */

interface Fixture {
  readonly home: string
  readonly env: NodeJS.ProcessEnv
  readonly cleanup: () => void
}

function createFixture(extraEnv: NodeJS.ProcessEnv = {}): Fixture {
  const home = mkdtempSync(join(tmpdir(), "ide-plugin-uninstall-"))
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    CMONIQ_TOOLS_FILE: join(home, ".config", "cmoniq", "cmoniq-tools.json"),
    ...extraEnv,
  }
  return { home, env, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test("uninstallIdePlugin removes every IDE slot and preserves settings and unrelated plugin files", () => {
  const fix = createFixture()
  try {
    const opencodeSettings = join(fix.home, ".config", "opencode", "opencode.json")
    const claudeSettings = join(fix.home, ".claude", "settings.json")
    const foreignOpencodePlugin = join(pluginAreaDir("opencode", fix.env), "user-plugin.js")
    const foreignClaudeSkill = join(pluginAreaDir("claude-code", fix.env), "my-skill", "SKILL.md")
    mkdirSync(dirname(opencodeSettings), { recursive: true })
    mkdirSync(dirname(claudeSettings), { recursive: true })
    mkdirSync(dirname(foreignOpencodePlugin), { recursive: true })
    mkdirSync(dirname(foreignClaudeSkill), { recursive: true })
    writeFileSync(opencodeSettings, '{"model":"keep-me"}\n', "utf8")
    writeFileSync(claudeSettings, '{"theme":"dark"}\n', "utf8")
    writeFileSync(foreignOpencodePlugin, "export default {}\n", "utf8")
    writeFileSync(foreignClaudeSkill, "---\nname: my-skill\n---\n", "utf8")

    installIdePlugin({ env: fix.env, ides: [...AGENTIC_IDES], registerWithIde: false })
    const result = uninstallIdePlugin({ env: fix.env, ides: [...AGENTIC_IDES] })

    assert.deepEqual([...result.removedIdes].sort(), [...AGENTIC_IDES].sort())
    assert.ok(result.removed.length > 0)
    for (const ide of AGENTIC_IDES) {
      assert.equal(existsSync(pluginSlotRoot(ide, fix.env)), false, `slot root of ${ide} should be gone`)
    }
    assert.equal(
      existsSync(join(pluginAreaDir("opencode", fix.env), "cmoniq-ide-adapter-tui")),
      false,
      "OpenCode TUI plugin folder should be pruned",
    )
    const after = inspectIdePlugins({ env: fix.env, ides: [...AGENTIC_IDES] })
    for (const slot of after.slots) {
      assert.equal(slot.installed, false, `inspector should report ${slot.ide} as not installed`)
    }
    assert.equal(readFileSync(opencodeSettings, "utf8"), '{"model":"keep-me"}\n')
    assert.equal(readFileSync(claudeSettings, "utf8"), '{"theme":"dark"}\n')
    assert.equal(readFileSync(foreignOpencodePlugin, "utf8"), "export default {}\n")
    assert.equal(readFileSync(foreignClaudeSkill, "utf8"), "---\nname: my-skill\n---\n")

    // Repeating uninstall is an idempotent no-op.
    const repeat = uninstallIdePlugin({ env: fix.env, ides: [...AGENTIC_IDES] })
    assert.deepEqual(repeat.removed, [])
    assert.deepEqual(repeat.removedIdes, [])
  } finally {
    fix.cleanup()
  }
})

test("uninstallIdePlugin removes Antigravity Windows bridge copies without deleting sibling plugins", () => {
  const winConfig = mkdtempSync(join(tmpdir(), "win-agy-config-"))
  const fix = createFixture({ ANTIGRAVITY_WINDOWS_CONFIG_DIR: winConfig, WSL_DISTRO_NAME: "Ubuntu" })
  try {
    const sibling = join(winConfig, "plugins", "other-plugin", "plugin.json")
    mkdirSync(dirname(sibling), { recursive: true })
    writeFileSync(sibling, '{"name":"other-plugin"}\n', "utf8")

    installIdePlugin({ env: fix.env, ides: ["antigravity"] })
    const winSlot = join(winConfig, "plugins", "cmoniq-ide-adapter")
    assert.equal(existsSync(join(winSlot, "hooks.json")), true)

    const result = uninstallIdePlugin({ env: fix.env, ides: ["antigravity"] })
    assert.equal(result.removed.some((path) => path === join(winSlot, "hooks.json")), true)
    assert.equal(existsSync(winSlot), false, "Windows bridge slot folder should be pruned")
    assert.equal(existsSync(sibling), true, "sibling Windows plugin should stay untouched")
  } finally {
    fix.cleanup()
    rmSync(winConfig, { recursive: true, force: true })
  }
})

test("uninstallIdePlugin removes cached copies for Claude Code and Codex while keeping cache roots", () => {
  const fix = createFixture()
  try {
    const claudeCache = join(fix.home, ".claude", "plugins", "cache", "cmoniq", "cmoniq-ide-adapter", "0.1.0")
    const codexCache = join(fix.home, ".codex", "plugins", "cache", "cmoniq", "cmoniq-ide-adapter", "0.1.0")
    mkdirSync(join(fix.home, ".claude", "plugins"), { recursive: true })
    writeFileSync(
      join(fix.home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "cmoniq-ide-adapter@cmoniq": [{ scope: "user", installPath: claudeCache, version: "0.1.0" }] },
      }),
    )
    mkdirSync(join(codexCache, "hooks"), { recursive: true })
    writeFileSync(join(codexCache, "hooks", "hooks.json"), "{}\n", "utf8")

    installIdePlugin({ env: fix.env, ides: ["claude-code", "codex"], registerWithIde: false })
    assert.equal(existsSync(join(claudeCache, "bin", "agentic-ide-hook.mjs")), true)

    const result = uninstallIdePlugin({ env: fix.env, ides: ["claude-code", "codex"] })
    assert.equal(result.removed.some((path) => path.startsWith(claudeCache)), true)
    assert.equal(result.removed.some((path) => path.startsWith(codexCache)), true)
    assert.equal(existsSync(join(fix.home, ".claude", "plugins", "cache", "cmoniq")), false)
    assert.equal(existsSync(join(fix.home, ".codex", "plugins", "cache", "cmoniq")), false)
    assert.equal(existsSync(join(fix.home, ".claude", "plugins", "cache")), true)
    assert.equal(existsSync(join(fix.home, ".codex", "plugins", "cache")), true)
  } finally {
    fix.cleanup()
  }
})
