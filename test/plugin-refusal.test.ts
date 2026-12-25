import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { hookScript } from "../src/plugin-slot/slot-content.js"

/** The entry points of the plugin: the program of OpenCode and the hook of every IDE. */
const ENTRYPOINTS = [
  {
    ide: "opencode",
    rel: "../../programs/opencode/plugin.js",
    staged: "programs/opencode/plugin.mjs",
    pack: null,
  },
  {
    ide: "claude-code",
    rel: "../../programs/claude-code/bin/agentic-ide-hook.mjs",
    staged: "programs/claude-code/bin/agentic-ide-hook.mjs",
    pack: "pack:claude-code",
  },
  {
    ide: "antigravity",
    rel: "../../programs/antigravity/scripts/agentic-ide-hook.mjs",
    staged: "programs/antigravity/scripts/agentic-ide-hook.mjs",
    pack: "pack:antigravity",
  },
] as const

/**
 * Stages an entry point in a folder where the build of the interface is not there.
 *
 * The layout of the folder is the layout of the package, so the places the entry point looks
 * for the interface are the places of the package - and none of them holds the build.
 */
function stage(entry: (typeof ENTRYPOINTS)[number]): { root: string; script: string } {
  const root = mkdtempSync(join(tmpdir(), "ide-adapter-refusal-"))
  const script = join(root, entry.staged)
  mkdirSync(dirname(script), { recursive: true })
  copyFileSync(fileURLToPath(new URL(entry.rel, import.meta.url)), script)
  return { root, script }
}

/** The refusal that every entry point writes when the interface is in none of its places. */
function assertRefusal(message: string, root: string, pack: string | null): void {
  assert.ok(
    message.includes("ERROR: @cmoniq/cmoniq-ide-adapter is in none of the places"),
    `the refusal does not open with the verdict and the cause: ${message}`,
  )
  assert.ok(
    message.includes(join(root, "dist", "src", "index.js")),
    `the refusal does not name the build of the checkout: ${message}`,
  )
  assert.ok(
    message.includes("The plugin cannot wire the interface without it."),
    `the refusal does not say what did not happen: ${message}`,
  )
  assert.ok(
    message.includes("To build the interface in the checkout:"),
    `the refusal does not name the way out: ${message}`,
  )
  if (pack) {
    assert.ok(
      message.includes(`npm run ${pack}`),
      `the refusal does not name the way out for the packed plugin: ${message}`,
    )
  }
}

test("the program of OpenCode refuses with the verdict, the cause and the way out", async () => {
  const entry = ENTRYPOINTS[0]
  const { root, script } = stage(entry)
  const plugin = (await import(pathToFileURL(script).href)) as {
    default: { setup: (ctx: unknown) => Promise<void> }
  }

  await assert.rejects(
    () => plugin.default.setup({}),
    (error: Error) => {
      assertRefusal(error.message, root, entry.pack)
      return true
    },
  )
})

test("the hook of every IDE names the reason on stderr and lets the session go on", () => {
  for (const entry of ENTRYPOINTS.filter((candidate) => candidate.ide !== "opencode")) {
    const { root, script } = stage(entry)
    const stateHome = join(root, "state")
    const run = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: "{}",
      env: { ...process.env, PATH: root, CMONIQ_TOOLS_FILE: join(root, "cmoniq-tools.json"), XDG_STATE_HOME: stateHome },
    })

    assert.equal(run.status, 0, `the hook of ${entry.ide} does not fail open`)
    assert.equal(run.stdout.trim(), "", `the hook of ${entry.ide} writes on stdout`)
    assert.ok(
      run.stderr.includes("WARNING: the hook of the interface plugin could not answer"),
      `the hook of ${entry.ide} keeps the reason to itself: ${run.stderr}`,
    )
    assertRefusal(run.stderr, root, entry.pack)

    const logFile = join(stateHome, "cmon-logging", "agentic-ide-hook", "hook-errors.log")
    assert.equal(existsSync(logFile), true, `the hook of ${entry.ide} writes hook-errors.log`)
    assert.ok(
      readFileSync(logFile, "utf8").includes("ERROR: @cmoniq/cmoniq-ide-adapter is in none of the places"),
      `hook-errors.log for ${entry.ide} carries the failure detail`,
    )
  }
})

/**
 * The hook of the plugin slot of Codex, in a folder where the build of the interface is not there.
 *
 * The slot of Codex names the build of the interface it wires, so a slot that names a build that
 * is not there is the case of the requirement: the plugin cannot load the interface of the
 * package.
 */
function stageCodexHook(): { root: string; script: string; missing: string } {
  const root = mkdtempSync(join(tmpdir(), "ide-adapter-refusal-codex-"))
  const script = join(root, "plugins", "cmoniq-ide-adapter", "bin", "agentic-ide-hook.mjs")
  const missing = join(root, "dist", "src", "index.js")
  mkdirSync(dirname(script), { recursive: true })
  writeFileSync(script, hookScript(pathToFileURL(missing).href, "createCodexAdapter"))
  return { root, script, missing }
}

test("the hook of Codex lets the session go on and names the reason on stderr (SRQ-AIA-010)", () => {
  const { root, script, missing } = stageCodexHook()
  const stateHome = join(root, "state")
  const run = spawnSync(process.execPath, [script], {
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: "SessionStart", session_id: "s1", cwd: root, source: "startup" }),
    env: {
      ...process.env,
      PATH: root,
      HOME: root,
      CMONIQ_TOOLS_FILE: join(root, "cmoniq-tools.json"),
      XDG_STATE_HOME: stateHome,
      // The warm daemon is off: the hook of the slot answers cold, as it does without a daemon.
      CMONIQ_HOOK_DAEMON: "off",
    },
  })

  assert.equal(run.status, 0, "the hook of Codex does not fail open")
  assert.equal(run.stdout.trim(), "", "the hook of Codex writes on stdout")
  assert.ok(
    run.stderr.includes("WARNING: the hook of the interface plugin could not answer"),
    `the hook of Codex keeps the reason to itself: ${run.stderr}`,
  )
  assert.ok(run.stderr.includes(missing), `the hook of Codex does not name the build it looked for: ${run.stderr}`)

  const logFile = join(stateHome, "cmon-logging", "agentic-ide-hook", "hook-errors.log")
  assert.equal(existsSync(logFile), true, "the hook of Codex writes hook-errors.log")
  assert.ok(
    readFileSync(logFile, "utf8").includes(missing),
    "hook-errors.log of Codex carries the build it looked for",
  )
})

/** Runs the hook of Claude Code from a folder without a build, as a marketplace delivers it. */
function runMarketplaceHook(payload: object, prepare?: (bin: string, registry: string) => void) {
  const { root, script } = stage(ENTRYPOINTS[1])
  const registry = join(root, "cmoniq-tools.json")
  // The commands of the developer's machine stay out: the PATH holds one folder of the test.
  const bin = join(root, "bin")
  mkdirSync(bin)
  prepare?.(bin, registry)
  return spawnSync(process.execPath, [script], {
    encoding: "utf8",
    input: JSON.stringify(payload),
    env: { ...process.env, PATH: bin, HOME: root, CMONIQ_TOOLS_FILE: registry, XDG_STATE_HOME: join(root, "state") },
  })
}

test("a plugin of a marketplace without any tool tells the developer at the start of the session", () => {
  const start = runMarketplaceHook({ hook_event_name: "SessionStart", session_id: "s1" })
  assert.equal(start.status, 0)
  assert.match(JSON.parse(start.stdout).systemMessage, /does nothing yet.*rizzstructions init --yes/)

  const later = runMarketplaceHook({ hook_event_name: "PreToolUse", session_id: "s1" })
  assert.equal(later.stdout, "", "the notice belongs to the start of the session, not to every tool call")
})

test("a plugin of a marketplace runs on the interface that npm installed beside an installed command", () => {
  const run = runMarketplaceHook({ hook_event_name: "UserPromptSubmit", session_id: "s1", prompt: "hi", cwd: tmpdir() }, (bin, registry) => {
    const tool = join(dirname(bin), "lib", "node_modules", "@cmoniq", "a-tool")
    mkdirSync(join(tool, "node_modules", "@cmoniq"), { recursive: true })
    symlinkSync(fileURLToPath(new URL("../..", import.meta.url)), join(tool, "node_modules", "@cmoniq", "cmoniq-ide-adapter"))
    writeFileSync(join(tool, "cli.js"), "")
    symlinkSync(join(tool, "cli.js"), join(bin, "rizzstructions"))
    const entry = join(tool, "tool.mjs")
    writeFileSync(entry, 'export const createTool = () => ({ id: "a", handle: () => [{ kind: "say", text: "the tool spoke" }] })\n')
    writeFileSync(registry, JSON.stringify({ version: 1, tools: { a: { ideHooks: [{ id: "a", entry, create: "createTool" }] } } }))
  })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /the tool spoke/, run.stderr)
})
