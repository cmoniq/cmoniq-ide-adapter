import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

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
      env: { ...process.env, CMONIQ_TOOLS_FILE: join(root, "cmoniq-tools.json"), XDG_STATE_HOME: stateHome },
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
