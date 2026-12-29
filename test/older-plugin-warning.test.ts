/** The warning when an older ide-adapter replaces the plugin of a newer one (SRQ-AIA-023). */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"
import { pathToFileURL } from "node:url"
import { AGENTIC_IDES, installIdePlugin, pluginSlotRoot, type AgenticIde } from "../src/index.js"

const homes: string[] = []
after(() => { for (const home of homes) rmSync(home, { recursive: true, force: true }) })

function makeHome(): { readonly home: string; readonly env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "older plugin "))
  homes.push(home)
  return { home, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") } }
}

/** A package folder of ide-adapter as npm leaves it on disk, nested in the tool that brought it. */
function makePackage(home: string, version: string, tool = `tool-${version}`): { readonly folder: string; readonly build: string } {
  const folder = join(home, tool, "node_modules", "@cmoniq", "cmoniq-ide-adapter")
  const build = join(folder, "dist", "src", "index.js")
  mkdirSync(join(folder, "dist", "src"), { recursive: true })
  writeFileSync(join(folder, "package.json"), JSON.stringify({ name: "@cmoniq/cmoniq-ide-adapter", version }))
  writeFileSync(build, "")
  return { folder, build }
}

/** Install in a process of its own, as a tool does, and read what the person sees. */
function installAsProgram(env: NodeJS.ProcessEnv, modulePath: string, ides: readonly AgenticIde[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const options = JSON.stringify({ ides, modulePath, registerWithIde: false })
  const script = `import { installIdePlugin } from ${JSON.stringify(new URL("../src/index.js", import.meta.url).href)}; installIdePlugin(${options})`
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { env, encoding: "utf8" })
}

/** The text of the slot file that names the installed build. */
function readSlot(ide: AgenticIde, env: NodeJS.ProcessEnv): string {
  const root = pluginSlotRoot(ide, env)
  const file = { opencode: root, "claude-code": join(root, "bin", "agentic-ide-hook.mjs"), codex: "", antigravity: join(root, "scripts", "agentic-ide-hook.mjs") }[ide]
  return file ? readFileSync(file, "utf8") : ""
}

describe("an older ide-adapter that replaces the plugin of a newer one", () => {
  it("is installed in every agentic IDE, with exit code 0 and one warning for each", () => {
    const { home, env } = makeHome()
    const [newer, older] = [makePackage(home, "0.17.0"), makePackage(home, "0.16.0")]
    installIdePlugin({ env, ides: AGENTIC_IDES, modulePath: newer.build, registerWithIde: false })

    const run = installAsProgram(env, older.build, AGENTIC_IDES)

    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout, "", "a caller prints JSON on stdout")
    const warnings = run.stderr.split(/^(?=WARNING:)/m)
    assert.equal(warnings.length, AGENTIC_IDES.length, run.stderr)
    for (const [index, ide] of AGENTIC_IDES.entries()) {
      for (const part of ["WARNING:", ide, "0.17.0", "0.16.0", newer.folder]) assert.ok(warnings[index]?.includes(part), `${part} is missing in: ${warnings[index]}`)
      if (ide !== "codex") assert.ok(readSlot(ide, env).includes(pathToFileURL(older.build).href), `${ide} does not run the older build`)
    }
    assert.equal(installAsProgram(env, older.build, AGENTIC_IDES).stderr, "", "a second install replaces nothing newer")
  })

  it("compares the numbers of the versions, not their text", () => {
    for (const [replaced, installed, warns] of [["0.10.0", "0.9.0", true], ["0.9.0", "0.10.0", false], ["1.0.0", "0.99.9", true], ["1.0.0", "1.0.0-rc.1", true], ["1.0.0-rc.1", "1.0.0", false]] as const) {
      const { home, env } = makeHome()
      installIdePlugin({ env, ides: ["claude-code"], modulePath: makePackage(home, replaced).build })
      const { stderr } = installAsProgram(env, makePackage(home, installed).build, ["claude-code"])
      assert.equal(stderr.startsWith("WARNING:"), warns, `${replaced} -> ${installed}: ${stderr}`)
    }
  })
})

describe("no warning is written", () => {
  it("on a machine without the plugin, for the same version from another folder, and for a newer version", () => {
    const { home, env } = makeHome()
    for (const [version, tool] of [["0.16.0", "one"], ["0.16.0", "two"], ["0.17.0", "three"]] as const) {
      const run = installAsProgram(env, makePackage(home, version, tool).build, AGENTIC_IDES)
      assert.deepEqual([run.status, run.stderr], [0, ""], `${version} from ${tool}`)
    }
  })

  it("when the folder of the replaced plugin is gone, and the plugin is installed", () => {
    const { home, env } = makeHome()
    const [newer, older] = [makePackage(home, "0.17.0"), makePackage(home, "0.16.0")]
    installIdePlugin({ env, ides: ["claude-code"], modulePath: newer.build })
    rmSync(newer.folder, { recursive: true })
    const run = installAsProgram(env, older.build, ["claude-code"])
    assert.deepEqual([run.status, run.stderr], [0, ""])
    assert.ok(readSlot("claude-code", env).includes(pathToFileURL(older.build).href))
  })

  it("when the installed plugin cannot be read, and the plugin is installed", () => {
    const { home, env } = makeHome()
    const older = makePackage(home, "0.16.0")
    const script = join(pluginSlotRoot("claude-code", env), "bin", "agentic-ide-hook.mjs")
    mkdirSync(join(script, ".."), { recursive: true })
    for (const content of ["", 'const INTERFACE = "file://%/index.js"', "not a script"]) {
      writeFileSync(script, content)
      assert.deepEqual([installAsProgram(env, older.build, ["claude-code"]).status, installAsProgram(env, older.build, ["claude-code"]).stderr], [0, ""], content)
    }
  })
})
