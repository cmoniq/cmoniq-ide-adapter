import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

/** The built command line of the package. */
const CLI_PATH = fileURLToPath(new URL("../src/cli.js", import.meta.url))

/**
 * The bin of the package holds a symlink to the command line.
 *
 * The npm bin of a package is a symlink, so the command is called through a path that is not
 * the path of the file it runs (SRQ-AIA-020).
 */
function makeBinLink(): string {
  const root = mkdtempSync(join(tmpdir(), "ide-adapter-cli-"))
  const link = join(root, "ide-adapter")
  symlinkSync(CLI_PATH, link)
  return link
}

test("the command line runs when it is called through the bin of the package", () => {
  const link = makeBinLink()
  try {
    const run = spawnSync(process.execPath, [link, "--help"], { encoding: "utf8" })
    assert.equal(run.status, 0)
    assert.match(run.stdout, /Usage: ide-adapter <settings\|mcp\|tools\|doctor>/)
  } finally {
    rmSync(dirname(link), { recursive: true, force: true })
  }
})

test("the command line runs when it is called through its own path", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /Usage: ide-adapter <settings\|mcp\|tools\|doctor>/)
})

test("the usage of the command line names the way to ask for help", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /--help/)
  assert.match(run.stdout, /-h/)
  assert.match(run.stdout, /ide-adapter/)
})

test("every group of the command line answers --help with its own usage", () => {
  for (const group of ["settings", "mcp", "tools", "doctor"]) {
    const run = spawnSync(process.execPath, [CLI_PATH, group, "--help"], { encoding: "utf8" })
    assert.equal(run.status, 0, `the group ${group} does not answer --help`)
    assert.match(run.stdout, /Usage: ide-adapter/, `the group ${group} names no usage`)
  }
})
