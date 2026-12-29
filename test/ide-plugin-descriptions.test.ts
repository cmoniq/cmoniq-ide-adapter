import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { AGENTIC_IDES, IDE_PLUGIN_DESCRIPTIONS } from "../src/index.js"

/** SRQ-AIA-009: what an IDE needs for the plugin is in its description, not in the installer. */
const COMPILED_SLOT_MODULES = fileURLToPath(new URL("../src/plugin-slot/", import.meta.url))

test("every agentic IDE has a description with the same entries", () => {
  assert.deepEqual(Object.keys(IDE_PLUGIN_DESCRIPTIONS).sort(), [...AGENTIC_IDES].sort())
  for (const ide of AGENTIC_IDES) {
    assert.deepEqual(
      Object.keys(IDE_PLUGIN_DESCRIPTIONS[ide]).sort(),
      ["activationStep", "listEvidencePaths", "listExtraCopies", "listSlotFiles", "pluginArea", "registration", "slotRoot", "userSteps"],
      ide,
    )
  }
})

test("every agentic IDE names the step that brings a new plugin into a session that already runs", () => {
  const steps = AGENTIC_IDES.map((ide) => IDE_PLUGIN_DESCRIPTIONS[ide].activationStep)
  for (const step of steps) assert.match(step, /\S/)
  assert.equal(new Set(steps).size, steps.length, "the IDEs differ, so no step is a copy of another one")
  assert.match(IDE_PLUGIN_DESCRIPTIONS["claude-code"].activationStep, /\/reload-plugins/)
  assert.match(IDE_PLUGIN_DESCRIPTIONS.codex.activationStep, /codex resume --last.*\/hooks/)
})

test("the code that all IDEs share names no IDE", () => {
  const shared = [
    "install-ide-plugin.js",
    "uninstall-ide-plugin.js",
    "inspect-ide-plugins.js",
    "run-registration-commands.js",
    "slot-content.js",
    "slot-layout.js",
    "slot-status.js",
  ]
  for (const file of shared) {
    const code = readFileSync(join(COMPILED_SLOT_MODULES, file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")
    assert.doesNotMatch(code, /opencode|claude|antigravity|codex/i, file)
  }
})
