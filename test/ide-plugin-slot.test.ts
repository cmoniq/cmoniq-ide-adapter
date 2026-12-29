import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import {
  AGENTIC_IDES,
  claudeCodeCachedPluginFiles,
  CODEX_PLUGIN_REF,
  codexCachedPluginFiles,
  codexConfigPath,
  detectEnabledIdes,
  detectInstalledIdes,
  inspectIdePlugins,
  installIdePlugin,
  isIdeEnabledInRegistry,
  pluginSlotRoot,
} from "../src/index.js"

/**
 * The plugin slot of an agentic IDE.
 *
 * The slot is the place the installer owns inside the plugin area of an IDE. The installer
 * writes there and nowhere else: the settings of the IDE stay as they were.
 */

interface Fixture {
  readonly home: string
  readonly env: NodeJS.ProcessEnv
  readonly cleanup: () => void
}

function fixture(): Fixture {
  const home = mkdtempSync(join(tmpdir(), "ide-plugin-slot-"))
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    CMONIQ_TOOLS_FILE: join(home, ".config", "cmoniq", "cmoniq-tools.json"),
  }
  return { home, env, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

/** The settings of an IDE, written before the installer runs. */
function writeIdeSettings(fix: Fixture): { readonly opencode: string; readonly claude: string } {
  const opencode = join(fix.home, ".config", "opencode", "opencode.json")
  const claude = join(fix.home, ".claude", "settings.json")
  mkdirSync(dirname(opencode), { recursive: true })
  mkdirSync(dirname(claude), { recursive: true })
  writeFileSync(opencode, `${JSON.stringify({ model: "a-model" }, null, 2)}\n`, "utf8")
  writeFileSync(claude, `${JSON.stringify({ theme: "dark" }, null, 2)}\n`, "utf8")
  return { opencode, claude }
}

test("the installer writes the slot of every IDE into the plugin area and changes no setting", () => {
  const fix = fixture()
  try {
    const settings = writeIdeSettings(fix)
    const before = {
      opencode: readFileSync(settings.opencode, "utf8"),
      claude: readFileSync(settings.claude, "utf8"),
    }

    const result = installIdePlugin({ env: fix.env, ides: [...AGENTIC_IDES] })

    assert.equal(result.slots.length, AGENTIC_IDES.length)
    for (const slot of result.slots) {
      assert.equal(slot.installed, true, `the slot of ${slot.ide} is not installed`)
      for (const file of slot.files) {
        assert.ok(existsSync(file.path), `${file.path} is missing`)
        assert.equal(file.present, true)
      }
    }

    // The settings of the IDE are the same as they were before the install.
    assert.equal(readFileSync(settings.opencode, "utf8"), before.opencode)
    assert.equal(readFileSync(settings.claude, "utf8"), before.claude)
  } finally {
    fix.cleanup()
  }
})

test("the slot of OpenCode is one plugin file in the plugins folder of the configuration", () => {
  const fix = fixture()
  try {
    installIdePlugin({ env: fix.env, ides: ["opencode"] })

    const root = pluginSlotRoot("opencode", fix.env)
    assert.equal(root, join(fix.home, ".config", "opencode", "plugins", "cmoniq-ide-adapter.js"))
    const content = readFileSync(root, "utf8")
    assert.match(content, /export default \{/)
    assert.match(content, /loadRegisteredIdeTools/)
  } finally {
    fix.cleanup()
  }
})

test("the slot of Claude Code holds the manifest, the hooks and the script of the hook", () => {
  const fix = fixture()
  try {
    installIdePlugin({ env: fix.env, ides: ["claude-code"] })

    const root = pluginSlotRoot("claude-code", fix.env)
    // Claude Code loads a plugin folder from here; it never scans `~/.claude/plugins/<name>`.
    assert.equal(root, join(fix.home, ".claude", "skills", "cmoniq-ide-adapter"))
    const manifest = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"))
    assert.equal(manifest.name, "cmoniq-ide-adapter")

    const hooks = JSON.parse(readFileSync(join(root, "hooks", "hooks.json"), "utf8"))
    assert.ok(hooks.hooks.SessionStart)
    assert.ok(hooks.hooks.Stop)
    assert.match(hooks.hooks.SessionStart[0].hooks[0].command, /agentic-ide-hook\.mjs/)
    assert.match(hooks.hooks.Stop[0].hooks[0].command, /agentic-ide-hook\.mjs/)

    const script = readFileSync(join(root, "bin", "agentic-ide-hook.mjs"), "utf8")
    assert.match(script, /createClaudeCodeAdapter/)
  } finally {
    fix.cleanup()
  }
})

test("the slot of Antigravity holds the manifest, the hooks and the script of the hook", () => {
  const fix = fixture()
  try {
    installIdePlugin({ env: fix.env, ides: ["antigravity"] })

    const root = pluginSlotRoot("antigravity", fix.env)
    const manifest = JSON.parse(readFileSync(join(root, "plugin.json"), "utf8"))
    assert.equal(manifest.name, "cmoniq-ide-adapter")

    const hooks = JSON.parse(readFileSync(join(root, "hooks.json"), "utf8"))
    const spec = hooks["cmoniq-ide-adapter"]
    assert.equal(spec.enabled, true)
    for (const flatHook of ["SessionStart", "PreInvocation", "PostInvocation", "Stop"]) {
      assert.equal(spec[flatHook][0].type, "command", `${flatHook} uses a flat handler entry`)
      assert.equal(spec[flatHook][0].command, "node ./scripts/agentic-ide-hook.mjs")
      assert.equal(spec[flatHook][0].hooks, undefined, `${flatHook} does not wrap in Claude Code hooks group`)
    }
    for (const toolHook of ["PreToolUse", "PostToolUse"]) {
      assert.equal(spec[toolHook][0].matcher, "*", `${toolHook} carries a tool matcher`)
      assert.equal(spec[toolHook][0].hooks[0].command, "node ./scripts/agentic-ide-hook.mjs")
    }

    const script = readFileSync(join(root, "scripts", "agentic-ide-hook.mjs"), "utf8")
    assert.match(script, /createAntigravityAdapter/)
  } finally {
    fix.cleanup()
  }
})

test("the inspector reports a slot that is not there and a slot that is", () => {
  const fix = fixture()
  try {
    const before = inspectIdePlugins({ env: fix.env, ides: [...AGENTIC_IDES] })
    for (const slot of before.slots) {
      assert.equal(slot.installed, false, `the slot of ${slot.ide} claims to be installed`)
      assert.equal(slot.files.every((file) => file.present), false)
    }

    installIdePlugin({ env: fix.env, ides: [...AGENTIC_IDES] })

    const after = inspectIdePlugins({ env: fix.env, ides: [...AGENTIC_IDES] })
    for (const slot of after.slots) {
      assert.equal(slot.installed, true, `the slot of ${slot.ide} is not installed`)
      assert.equal(slot.modulePresent, true)
    }
  } finally {
    fix.cleanup()
  }
})

test("the inspector names the IDEs that are on the machine when none is named", () => {
  const fix = fixture()
  try {
    assert.deepEqual(inspectIdePlugins({ env: fix.env }).slots, [])

    installIdePlugin({ env: fix.env, ides: ["opencode"] })

    const detected = inspectIdePlugins({ env: fix.env })
    assert.deepEqual(
      detected.slots.map((slot) => slot.ide),
      ["opencode"],
    )
  } finally {
    fix.cleanup()
  }
})

test("a machine that Claude Code ran on is detected before any plugin was written", () => {
  const fix = fixture()
  try {
    mkdirSync(join(fix.home, ".claude", "skills"), { recursive: true })
    assert.deepEqual(detectInstalledIdes(fix.env), [], "a folder of skills alone does not prove the IDE")
    mkdirSync(join(fix.home, ".claude", "plugins"), { recursive: true })
    assert.deepEqual(detectInstalledIdes(fix.env), ["claude-code"])
    const inspected = inspectIdePlugins({ env: fix.env })
    assert.equal(inspected.slots.length, 1)
    assert.equal(inspected.slots[0].ide, "claude-code")
    assert.equal(inspected.slots[0].installed, false)
    assert.equal(inspected.slots[0].root, pluginSlotRoot("claude-code", fix.env))
  } finally {
    fix.cleanup()
  }
})

test("a machine that Antigravity ran on is detected before any plugin was written", () => {
  for (const dir of ["antigravity-cli", "antigravity", "antigravity-ide"]) {
    const fix = fixture()
    try {
      mkdirSync(join(fix.home, ".gemini", "config"), { recursive: true })
      assert.deepEqual(detectInstalledIdes(fix.env), [], "an empty .gemini/config does not prove Antigravity")
      mkdirSync(join(fix.home, ".gemini", dir), { recursive: true })
      assert.deepEqual(detectInstalledIdes(fix.env), ["antigravity"])
      const installed = installIdePlugin({ env: fix.env })
      assert.equal(installed.slots.some((slot) => slot.ide === "antigravity" && slot.installed), true)
    } finally {
      fix.cleanup()
    }
  }
})

test("the slot of Codex is a local marketplace that lists the plugin of the interface", () => {
  const fix = fixture()
  try {
    installIdePlugin({ env: fix.env, ides: ["codex"] })
    const root = pluginSlotRoot("codex", fix.env)
    assert.equal(root, join(fix.home, ".codex", "plugins", "cmoniq"))

    const marketplace = JSON.parse(readFileSync(join(root, ".agents", "plugins", "marketplace.json"), "utf8"))
    assert.equal(marketplace.name, "cmoniq")
    assert.deepEqual(marketplace.plugins[0].source, { source: "local", path: "./plugins/cmoniq-ide-adapter" })

    const plugin = join(root, "plugins", "cmoniq-ide-adapter")
    assert.equal(JSON.parse(readFileSync(join(plugin, ".codex-plugin", "plugin.json"), "utf8")).name, "cmoniq-ide-adapter")
    const hooks = JSON.parse(readFileSync(join(plugin, "hooks", "hooks.json"), "utf8")).hooks
    assert.ok(hooks.PreToolUse[0].hooks[0].command.includes("${PLUGIN_ROOT}/bin/agentic-ide-hook.mjs"))
    assert.ok(hooks.SessionEnd[0].hooks[0].timeout <= 3, "Codex cuts a SessionEnd hook to 3 seconds")
    assert.ok(hooks.Interrupt[0].hooks[0].timeout <= 3, "Codex cuts an Interrupt hook to 3 seconds")
    // Every hook of Codex names itself: the front end shows that text while the hook runs.
    const named = Object.entries(hooks) as [string, { hooks: { statusMessage?: string }[] }[]][]
    for (const [event, handlers] of named) {
      assert.ok(handlers[0].hooks[0].statusMessage, `the hook of ${event} has no status message`)
    }
    assert.ok(readFileSync(join(plugin, "bin", "agentic-ide-hook.mjs"), "utf8").includes("createCodexAdapter()"))
  } finally {
    fix.cleanup()
  }
})

test("a broken plugin-slot hook fails open while logging the error to stderr and hook-errors.log", () => {
  const fix = fixture()
  try {
    const brokenModule = join(fix.home, "missing-interface.js")
    const stateHome = join(fix.home, "state")
    installIdePlugin({ env: fix.env, ides: ["antigravity"], modulePath: brokenModule })

    const root = pluginSlotRoot("antigravity", fix.env)
    const script = join(root, "scripts", "agentic-ide-hook.mjs")
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: "{}",
      env: { ...fix.env, XDG_STATE_HOME: stateHome },
    })

    assert.equal(run.status, 0, "a broken plugin-slot hook must fail open with exit 0")
    assert.equal(run.stdout.trim(), "", "a broken plugin-slot hook writes nothing to stdout")
    assert.match(run.stderr, /WARNING: the hook of the interface plugin could not answer/)
    assert.match(run.stderr, /missing-interface\.js/)

    const logFile = join(stateHome, "cmon-logging", "agentic-ide-hook", "hook-errors.log")
    assert.equal(existsSync(logFile), true, "a broken plugin-slot hook writes hook-errors.log")
    const logContent = readFileSync(logFile, "utf8")
    assert.match(logContent, /ERROR \| agentic-ide-hook \| adapter=createAntigravityAdapter/)
    assert.match(logContent, /missing-interface\.js/)
  } finally {
    fix.cleanup()
  }
})

test("codexCachedPluginFiles maps the 3 cached plugin files and excludes the marketplace manifest", () => {
  const fix = fixture()
  try {
    const cached = codexCachedPluginFiles("/fake/dist/src/index.js", fix.env)
    const cacheRoot = join(fix.home, ".codex", "plugins", "cache", "cmoniq", "cmoniq-ide-adapter", "0.1.0")
    assert.equal(CODEX_PLUGIN_REF, "cmoniq-ide-adapter@cmoniq")
    assert.equal(codexConfigPath(fix.env), join(fix.home, ".codex", "config.toml"))
    assert.deepEqual(
      cached.map((f) => f.path).sort(),
      [
        join(cacheRoot, ".codex-plugin", "plugin.json"),
        join(cacheRoot, "bin", "agentic-ide-hook.mjs"),
        join(cacheRoot, "hooks", "hooks.json"),
      ],
    )
  } finally {
    fix.cleanup()
  }
})

test("claudeCodeCachedPluginFiles maps cached installPath from installed_plugins.json and installIdePlugin updates it", () => {
  const fix = fixture()
  try {
    assert.deepEqual(claudeCodeCachedPluginFiles("/fake/dist/src/index.js", fix.env), [])

    const cacheRoot = join(fix.home, ".claude", "plugins", "cache", "cmoniq", "cmoniq-ide-adapter", "0.1.0")
    mkdirSync(join(fix.home, ".claude", "plugins"), { recursive: true })
    writeFileSync(
      join(fix.home, ".claude", "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "cmoniq-ide-adapter@cmoniq": [{ scope: "user", installPath: cacheRoot, version: "0.1.0" }] },
      }),
    )

    const cached = claudeCodeCachedPluginFiles("/fake/dist/src/index.js", fix.env)
    assert.deepEqual(
      cached.map((f) => f.path).sort(),
      [
        join(cacheRoot, ".claude-plugin", "plugin.json"),
        join(cacheRoot, "bin", "agentic-ide-hook.mjs"),
        join(cacheRoot, "hooks", "hooks.json"),
      ],
    )

    installIdePlugin({ env: fix.env, ides: ["claude-code"], modulePath: "/fake/dist/src/index.js" })
    const cachedHook = readFileSync(join(cacheRoot, "bin", "agentic-ide-hook.mjs"), "utf8")
    assert.match(cachedHook, /file:\/\/\/fake\/dist\/src\/index\.js/)
    assert.match(cachedHook, /cwd:\s*tmpdir\(\)/, "warm hook daemon must spawn outside session worktrees")
  } finally {
    fix.cleanup()
  }
})

test("detectEnabledIdes excludes IDEs disabled in cmoniq-tools.json globally or per-tool while ignoring runtime kill switches", () => {
  const fix = fixture()
  try {
    mkdirSync(join(fix.home, ".claude", "plugins"), { recursive: true })
    mkdirSync(join(fix.home, ".codex"), { recursive: true })
    writeFileSync(join(fix.home, ".codex", "installation_id"), "test-id\n", "utf8")
    assert.deepEqual(detectInstalledIdes(fix.env), ["claude-code", "codex"])
    assert.deepEqual(detectEnabledIdes(fix.env), ["claude-code", "codex"])

    const toolsPath = fix.env.CMONIQ_TOOLS_FILE!
    mkdirSync(dirname(toolsPath), { recursive: true })
    writeFileSync(
      toolsPath,
      JSON.stringify({
        version: 1,
        enabled: false,
        ides: { codex: { enabled: false } },
        tools: { rattorney: { ides: { "claude-code": false } } },
      }),
      "utf8",
    )

    assert.deepEqual(detectInstalledIdes(fix.env), ["claude-code", "codex"])
    assert.deepEqual(detectEnabledIdes({ ...fix.env, CMONIQ_DISABLED: "1" }), ["claude-code"])
    assert.deepEqual(detectEnabledIdes(fix.env, "rizzstructions"), ["claude-code"])
    assert.deepEqual(detectEnabledIdes(fix.env, "rattorney"), [])
    assert.equal(isIdeEnabledInRegistry({ version: 1, ides: { codex: { enabled: false } }, tools: {} }, "codex"), false)
    assert.equal(isIdeEnabledInRegistry({ version: 1, ides: { codex: { enabled: false } }, tools: {} }, "claude-code"), true)

    // Malformed registry fails open to detectInstalledIdes.
    writeFileSync(toolsPath, "{ not-json", "utf8")
    assert.deepEqual(detectEnabledIdes(fix.env), ["claude-code", "codex"])
  } finally {
    fix.cleanup()
  }
})
