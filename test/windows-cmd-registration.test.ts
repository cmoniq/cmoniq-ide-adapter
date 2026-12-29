import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, it } from "node:test"
import { codexRegistrationCommands } from "../src/plugin-slot/codex-registration.js"
import { runRegistrationCommands } from "../src/plugin-slot/run-registration-commands.js"

const tempDirs: string[] = []

function makeTempDir(prefix = "ide-adapter-win-cmd-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

function createCodexCmdFixture(root: string): {
  readonly binDir: string
  readonly callsFile: string
  readonly env: NodeJS.ProcessEnv
} {
  const binDir = join(root, "dir with spaces (1)")
  const homeDir = join(root, "fake home")
  mkdirSync(binDir, { recursive: true })
  mkdirSync(homeDir, { recursive: true })
  const callsFile = join(root, "codex-calls.jsonl")

  // Extensionless POSIX stub alongside .cmd shim matching real npm global installs.
  writeFileSync(join(binDir, "codex"), "#!/bin/sh\necho POSIX-STUB-MUST-NOT-RUN\nexit 99\n")
  writeFileSync(
    join(binDir, "fake-codex.js"),
    [
      "const fs = require('node:fs');",
      "const args = process.argv.slice(2);",
      `fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');`,
      "if (process.env.FAKE_CODEX_FAIL === '1') {",
      "  process.stderr.write('no such marketplace\\n');",
      "  process.exit(3);",
      "}",
      "process.exit(0);",
    ].join("\n"),
  )
  writeFileSync(join(binDir, "codex.cmd"), `@ECHO OFF\r\n"${process.execPath}" "%~dp0\\fake-codex.js" %*\r\n`)

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    PATH: `${binDir};${process.env.SystemRoot ?? "C:\\Windows"}\\System32`,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
  }
  return { binDir, callsFile, env }
}

describe("Windows .cmd shim execution in runRegistrationCommands", { skip: process.platform !== "win32" }, () => {
  it("runs bare 'codex' registration commands via codex.cmd and ignores extensionless POSIX stubs", () => {
    const root = makeTempDir()
    const { callsFile, env } = createCodexCmdFixture(root)
    const commands = codexRegistrationCommands(env)

    const failure = runRegistrationCommands(commands, env)
    assert.equal(failure, undefined, `expected registration to succeed, got: ${failure}`)
    assert.equal(existsSync(callsFile), true)
    const recorded = readFileSync(callsFile, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])
    assert.deepEqual(
      recorded,
      commands.map(([, ...args]) => args),
    )
  })

  it("runs direct .cmd paths preserving cmd metacharacters without shell injection and surfaces non-zero exits", () => {
    const root = makeTempDir()
    const { binDir, callsFile, env } = createCodexCmdFixture(root)
    const directCmd = join(binDir, "codex.cmd")
    const hostileArg = 'cmoniq&echo PWNED "quoted"'

    const ok = runRegistrationCommands([[directCmd, "plugin", "add", hostileArg]], env)
    assert.equal(ok, undefined, `expected direct codex.cmd to succeed, got: ${ok}`)
    const recorded = readFileSync(callsFile, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as string[])
    assert.deepEqual(recorded, [["plugin", "add", hostileArg]])

    const failed = runRegistrationCommands([[directCmd, "plugin", "add", "bad"]], {
      ...env,
      FAKE_CODEX_FAIL: "1",
    })
    assert.ok(failed, "expected non-zero exit to return a failure message")
    assert.match(failed, /failed \(exit 3\): no such marketplace/)
  })
})
