/**
 * The machine of a test run: loaded before every test file (`node --test --import`).
 *
 * Isolates XDG config/state/cache roots and the tools registry so tests (including
 * `changed-paths-tracker` and focus/ability helpers) never read or write the developer's
 * `~/.local/state` or `~/.config`, and strips ambient host service/config variables
 * (`ANTHROPIC_BASE_URL`, `SQUIRRELEVANT_CONFIG`, `RIZZSTRUCTIONS_STATE_DIR`,
 * `RATTORNEY_CONFIG_DIR`, `CMONIQ_WORK_FOCUS_STATE_DIR`) unless a test passes them explicitly.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Ambient host service/config variables cleared before every ide-adapter test process runs. */
export const MACHINE_SERVICE_ENV = [
  "ANTHROPIC_BASE_URL",
  "SQUIRRELEVANT_CONFIG",
  "RIZZSTRUCTIONS_STATE_DIR",
  "RATTORNEY_CONFIG_DIR",
  "CMONIQ_WORK_FOCUS_STATE_DIR",
] as const

const machine = mkdtempSync(join(tmpdir(), "ide-adapter-suite-machine-"))

process.env.XDG_CONFIG_HOME = join(machine, "config")
process.env.XDG_STATE_HOME = join(machine, "state")
process.env.XDG_CACHE_HOME = join(machine, "cache")
process.env.CMONIQ_TOOLS_FILE = join(machine, "config", "cmoniq", "cmoniq-tools.json")

for (const name of MACHINE_SERVICE_ENV) {
  delete process.env[name]
}

process.on("exit", () => {
  rmSync(machine, { recursive: true, force: true })
})
