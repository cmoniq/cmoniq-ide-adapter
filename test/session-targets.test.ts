import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import {
  readSessionTargets,
  sessionTargetsFile,
  writeSessionTargets,
} from "../src/index.js"

test("writeSessionTargets and readSessionTargets persist deduplicated target:<id> entries cross-IDE", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-targets-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { CMONIQ_WORK_FOCUS_STATE_DIR: dir } as NodeJS.ProcessEnv

  assert.deepEqual(readSessionTargets("ses-missing", env), [])

  // Program-prefixed session keys normalize to bare session IDs and filter out "general".
  writeSessionTargets("claude-code/ses-1", ["babel", "general", "babel", " "], env)
  assert.deepEqual(readSessionTargets("ses-1", env), ["target:babel"])
  assert.deepEqual(readSessionTargets("antigravity/ses-1", env), ["target:babel"])

  // Overwriting updates the session's active handbooks cleanly; already-prefixed target:* entries stay single-prefixed.
  writeSessionTargets("ses-1", ["target:preact", "docusaurus"], env)
  assert.deepEqual(readSessionTargets("ses-1", env), ["target:preact", "target:docusaurus"])

  // Corrupt JSON degrades safely to an empty list rather than throwing.
  const corrupt = sessionTargetsFile("ses-corrupt", env)
  mkdirSync(dirname(corrupt), { recursive: true })
  writeFileSync(corrupt, "{not-valid-json", "utf8")
  assert.deepEqual(readSessionTargets("ses-corrupt", env), [])
})
