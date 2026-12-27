/**
 * Suite-level environment isolation (`test/suite-setup.ts`).
 *
 * Proves that an ide-adapter test run isolates XDG roots away from the developer's home
 * directory and strips ambient host service variables (`ANTHROPIC_BASE_URL`,
 * `SQUIRRELEVANT_CONFIG`, `RIZZSTRUCTIONS_STATE_DIR`, `RATTORNEY_CONFIG_DIR`,
 * `CMONIQ_WORK_FOCUS_STATE_DIR`) before any test runs, while explicit overrides still work.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { promisify } from "node:util"
import { checkClaudeToolSearchEnv } from "../src/mcp/check-claude-tool-search.js"
import { MACHINE_SERVICE_ENV } from "./suite-setup.js"

const execFileAsync = promisify(execFile)

test("the running test process starts with isolated XDG state and without ambient service variables", () => {
  for (const name of MACHINE_SERVICE_ENV) {
    assert.equal(process.env[name], undefined, `${name} must be cleared before tests run`)
  }
  assert.ok(process.env.XDG_STATE_HOME?.startsWith(tmpdir()), "XDG_STATE_HOME must point into tmpdir")
  assert.equal(checkClaudeToolSearchEnv(process.env), undefined)
})

test("suite-setup strips poisoned host service variables before a test runs", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ide-adapter-suite-setup-test-"))
  try {
    const poisonedEnv: NodeJS.ProcessEnv = { ...process.env }
    for (const name of MACHINE_SERVICE_ENV) {
      poisonedEnv[name] = `http://service.example.invalid/${name.toLowerCase()}`
    }
    poisonedEnv.ANTHROPIC_BASE_URL = "https://api.example.invalid/anthropic"
    poisonedEnv.SQUIRRELEVANT_CONFIG = join(scratch, "poisoned-sq.json")

    const suiteSetupUrl = new URL("./suite-setup.js", import.meta.url).href
    const toolSearchUrl = new URL("../src/mcp/check-claude-tool-search.js", import.meta.url).href
    const probeOutputPath = join(scratch, "probe-result.json")

    const probeScript = `
      import { writeFileSync } from "node:fs"
      const [probeOutputPath, suiteSetupUrl, toolSearchUrl] = process.argv.slice(1)
      const { MACHINE_SERVICE_ENV } = await import(suiteSetupUrl)
      const { checkClaudeToolSearchEnv } = await import(toolSearchUrl)

      const remainingEnv = MACHINE_SERVICE_ENV.filter((name) => process.env[name] !== undefined)
      const warning = checkClaudeToolSearchEnv(process.env) ?? null
      writeFileSync(
        probeOutputPath,
        JSON.stringify({ remainingEnv, warning, xdgStateHome: process.env.XDG_STATE_HOME ?? null }),
      )
    `

    await execFileAsync(
      process.execPath,
      [
        "--import",
        suiteSetupUrl,
        "--input-type=module",
        "-e",
        probeScript,
        probeOutputPath,
        suiteSetupUrl,
        toolSearchUrl,
      ],
      { env: poisonedEnv, encoding: "utf8" },
    )

    const result = JSON.parse(readFileSync(probeOutputPath, "utf8")) as {
      remainingEnv: string[]
      warning: unknown
      xdgStateHome: string | null
    }
    assert.deepEqual(result.remainingEnv, [], "every ambient service variable must be removed")
    assert.equal(result.warning, null, "checkClaudeToolSearchEnv must ignore outer shell ANTHROPIC_BASE_URL")
    assert.ok(result.xdgStateHome?.startsWith(tmpdir()), "XDG_STATE_HOME must be isolated in tmpdir")

    // Product code still honors an explicitly passed ANTHROPIC_BASE_URL.
    const explicitWarning = checkClaudeToolSearchEnv({ ANTHROPIC_BASE_URL: "https://api.example.invalid/anthropic" })
    assert.ok(explicitWarning, "explicit non-Anthropic ANTHROPIC_BASE_URL must still produce a warning")
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
