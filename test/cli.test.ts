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
    assert.match(run.stdout, /Usage: ide-adapter <settings\|mcp\|tools\|quota\|doctor>/)
  } finally {
    rmSync(dirname(link), { recursive: true, force: true })
  }
})

test("the command line runs when it is called through its own path", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /Usage: ide-adapter <settings\|mcp\|tools\|quota\|doctor>/)
})

test("the usage of the command line names the way to ask for help", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /--help/)
  assert.match(run.stdout, /-h/)
  assert.match(run.stdout, /ide-adapter/)
})

test("every group of the command line answers --help with its own usage", () => {
  for (const group of ["settings", "mcp", "tools", "quota", "doctor"]) {
    const run = spawnSync(process.execPath, [CLI_PATH, group, "--help"], { encoding: "utf8" })
    assert.equal(run.status, 0, `the group ${group} does not answer --help`)
    assert.match(run.stdout, new RegExp(`^Usage: ide-adapter ${group} `, "m"), `the group ${group} names no usage of its own`)
    assert.doesNotMatch(
      run.stdout,
      /Usage: ide-adapter <settings\|mcp\|tools\|quota\|doctor>/,
      `the group ${group} answers with the usage of the command line`,
    )
  }
})

test("the group of the settings answers every way of asking for help with its own usage", () => {
  for (const args of [["settings", "--help"], ["settings", "-h"], ["settings", "plan", "--help"]]) {
    const run = spawnSync(process.execPath, [CLI_PATH, ...args], { encoding: "utf8" })
    assert.equal(run.status, 0, `ide-adapter ${args.join(" ")} does not answer with its usage`)
    assert.match(run.stdout, /^Usage: ide-adapter settings /m, `ide-adapter ${args.join(" ")} names no usage of its own`)
    assert.doesNotMatch(
      run.stdout,
      /Usage: ide-adapter <settings\|mcp\|tools\|quota\|doctor>/,
      `ide-adapter ${args.join(" ")} answers with the usage of the command line`,
    )
  }
})

test("the group of the settings without a command answers with its own usage", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "settings"], { encoding: "utf8" })
  assert.equal(run.status, 0)
  assert.match(run.stdout, /^Usage: ide-adapter settings /m)
})

test("an unknown command of the group of the settings names the commands of the group", () => {
  const run = spawnSync(process.execPath, [CLI_PATH, "settings", "bogus"], { encoding: "utf8" })
  assert.equal(run.status, 2)
  assert.match(run.stderr, /REFUSED:.*Unknown settings subcommand "bogus"/)
  assert.match(run.stderr, /plan, approve, status, adopt/)
  assert.match(run.stderr, /^Usage: ide-adapter settings /m)
})
