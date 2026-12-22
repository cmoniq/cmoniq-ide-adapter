import assert from "node:assert/strict"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { afterEach, test } from "node:test"
import {
  CODEX_PLUGIN_REF,
  CODEX_TRUST_STEP,
  codexCachedPluginFiles,
  codexConfigPath,
  detectInstalledIdes,
  inspectIdePlugins,
  installIdePlugin,
  pluginSlotRoot,
  runRegistrationCommands,
} from "../src/index.js"

/**
 * SRQ-AIA-009: the slot of Codex counts as done only when Codex runs the plugin.
 *
 * A stand-in for `codex` notes every call. Its answer is the one of codex-cli 0.177.4: the add of
 * the plugin copies it into the cache and switches it on in `config.toml`. That the real Codex
 * then runs the hooks is what `lib/check_ide_install.mjs` proves.
 */
const homes: string[] = []
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })))

function machine(codexAnswer?: string) {
  const home = mkdtempSync(join(tmpdir(), "codex-registration-"))
  homes.push(home)
  const bin = join(home, "bin")
  mkdirSync(bin)
  const calls = join(home, "calls.log")
  if (codexAnswer !== undefined) {
    writeFileSync(join(bin, "codex"), `#!/bin/sh\necho "$*" >> "${calls}"\n${codexAnswer}\n`)
    chmodSync(join(bin, "codex"), 0o755)
  }
  const env: NodeJS.ProcessEnv = { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: bin }
  return { home, env, calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []) }
}

/** What Codex leaves behind when it added the plugin. */
function writeCodexState(env: NodeJS.ProcessEnv, trusted: boolean): void {
  const cached = codexCachedPluginFiles("/build/index.js", env)
  const cacheRoot = dirname(dirname(cached[0].path))
  cpSync(join(pluginSlotRoot("codex", env), "plugins", "cmoniq-ide-adapter"), cacheRoot, { recursive: true })
  const trust = trusted ? `\n[hooks.state."${CODEX_PLUGIN_REF}:hooks/hooks.json:stop:0:0"]\ntrusted_content_hash = "sha256:a"\n` : ""
  writeFileSync(codexConfigPath(env), `[plugins."${CODEX_PLUGIN_REF}"]\nenabled = true\n${trust}`)
}

const pendingOf = (env: NodeJS.ProcessEnv) => inspectIdePlugins({ env, ides: ["codex"] }).slots[0].pending

test("the installer lets Codex add the marketplace and then the plugin", () => {
  const { env, calls } = machine("exit 0")
  const result = installIdePlugin({ env, ides: ["codex"] })
  assert.deepEqual(result.failures, [])
  assert.deepEqual(calls(), [
    `plugin marketplace add ${pluginSlotRoot("codex", env)}`,
    `plugin add ${CODEX_PLUGIN_REF}`,
  ])
})

test("written files alone leave the registration and the trust to do", () => {
  const { env, calls } = machine("exit 0")
  const result = installIdePlugin({ env, ides: ["codex"], registerWithIde: false })
  assert.deepEqual(calls(), [])
  assert.equal(result.slots[0].installed, true)
  assert.deepEqual(result.slots[0].pending, [
    `codex plugin marketplace add ${pluginSlotRoot("codex", env)}`,
    `codex plugin add ${CODEX_PLUGIN_REF}`,
    CODEX_TRUST_STEP,
  ])
})

test("a registered plugin waits for the trust, a trusted one for nothing", () => {
  const { env } = machine()
  installIdePlugin({ env, ides: ["codex"], registerWithIde: false })
  writeCodexState(env, false)
  assert.deepEqual(pendingOf(env), [CODEX_TRUST_STEP])
  writeCodexState(env, true)
  assert.deepEqual(pendingOf(env), [])
})

test("a plugin that is switched off is not reported as registered", () => {
  const { env } = machine()
  installIdePlugin({ env, ides: ["codex"], registerWithIde: false })
  writeCodexState(env, true)
  writeFileSync(codexConfigPath(env), readFileSync(codexConfigPath(env), "utf8").replace("enabled = true", "enabled = false"))
  assert.equal(pendingOf(env).length, 2)
})

test("a copy of an older version is not reported as registered", () => {
  const { env } = machine()
  installIdePlugin({ env, ides: ["codex"], registerWithIde: false })
  writeCodexState(env, true)
  const script = codexCachedPluginFiles("/build/index.js", env).find((file) => file.path.endsWith(".mjs"))
  writeFileSync(script!.path, "// the older version\n")
  assert.equal(pendingOf(env).length, 2)
})

test("a refusal of Codex and a missing Codex are reported, and the slot is written all the same", () => {
  const refusing = machine("echo 'no such marketplace' >&2; exit 3")
  const refused = installIdePlugin({ env: refusing.env, ides: ["codex"] })
  assert.match(refused.failures[0], /plugin marketplace add .* failed \(exit 3\): no such marketplace/)
  assert.equal(refusing.calls().length, 1, "the plugin is not added from a marketplace that was refused")

  const missing = installIdePlugin({ env: machine().env, ides: ["codex"] })
  assert.match(missing.failures[0], /ENOENT/)
  assert.equal(missing.slots[0].installed, true)
})

test("a registration command that hangs reports what it waited for and how to continue", () => {
  const failure = runRegistrationCommands(
    [[process.execPath, "-e", "setTimeout(() => {}, 5000)"]],
    process.env,
    { timeoutMs: 100 },
  )
  assert.ok(failure, "a hanging registration command must return a failure message")
  assert.match(failure, /timed out after 0\.1 s waiting for .* to finish registration/)
  assert.match(failure, /run `.*` yourself to see what it waits for, then re-run init\/update/)
})

test("no other IDE has a step left once its files are written", () => {
  const { env } = machine()
  const { slots } = installIdePlugin({ env, ides: ["opencode", "claude-code", "antigravity"] })
  assert.deepEqual(slots.flatMap((slot) => slot.pending), [])
})

test("a Codex that ran once or that is logged in is detected before any plugin was written", () => {
  for (const trace of ["installation_id", "auth.json"]) {
    const { home, env } = machine()
    mkdirSync(join(home, ".codex", "skills"), { recursive: true })
    assert.deepEqual(detectInstalledIdes(env), [], "a folder of skills alone does not prove the IDE")
    writeFileSync(join(home, ".codex", trace), "")
    assert.deepEqual(detectInstalledIdes(env), ["codex"])
  }
})
