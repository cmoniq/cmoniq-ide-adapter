import { strict as assert } from "node:assert"
import { execFile } from "node:child_process"
import { cpSync, existsSync, lstatSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { packRuntime, type PackedPackage } from "../src/pack/runtime.js"

const execFileAsync = promisify(execFile)

/** The folder of the packages of the repository, one level above the interface. */
const PROJECTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")

/** The package of the redaction, as it is packed: its build, its manifest and its rule file. */
const CMON_LOGGING_ROOT = join(PROJECTS, "cmon-logging")

/** The cmon-logging package as the pack script packs it. */
const CMON_LOGGING: PackedPackage = {
  name: "@cmoniq/cmoniq-logging",
  built: join(CMON_LOGGING_ROOT, "dist", "src"),
  manifest: join(CMON_LOGGING_ROOT, "package.json"),
  rules: join(CMON_LOGGING_ROOT, "..", "redactor", "redact-rules.tsv"),
}

/**
 * The reader of a runtime: it loads the package of the redaction and writes a line.
 *
 * The rules of the redaction are read on the first use, so the reader waits between the load
 * and the use - a pack that swaps the runtime in between is exactly what has to stay safe.
 */
const READER = `const url = process.argv[2]
const delay = Number(process.argv[3] ?? 0)
const mod = await import(url)
await new Promise((resolve) => setTimeout(resolve, delay))
try {
  console.log("OK " + mod.redactText("token=secret-value"))
} catch (err) {
  console.log("[REDACTION FAILED] " + err.message)
}
`

test("a reader that starts during a pack finds a complete runtime", async () => {
  assert.ok(
    existsSync(CMON_LOGGING.built),
    `cmon-logging is not built (${CMON_LOGGING.built}) - build the packages first`,
  )
  const dir = mkdtempSync(join(tmpdir(), "pack-runtime-"))
  const runtimeDir = join(dir, "runtime")
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)

  packRuntime({ runtimeDir, packages: [CMON_LOGGING] })

  // Every reader starts before a pack and redacts after it: it holds a version of the
  // runtime while the runtime is replaced.
  const readers = []
  for (let round = 0; round < 6; round++) {
    readers.push(runReader(reader, runtimeDir))
    packRuntime({ runtimeDir, packages: [CMON_LOGGING] })
    await sleep(10)
  }
  const outputs = await Promise.all(readers)

  for (const output of outputs) {
    assert.ok(
      !output.stdout.includes("[REDACTION FAILED]"),
      `a reader found a runtime without its rules: ${output.stdout}`,
    )
    assert.ok(
      !output.stderr.includes("Cannot find module"),
      `a reader found no runtime at all: ${output.stderr}`,
    )
  }

  // The runtime in place is a link to a version: a reader follows it to a complete tree.
  const link = join(runtimeDir, "node_modules")
  assert.ok(lstatSync(link).isSymbolicLink(), "the runtime in place is no link")
  assert.ok(readlinkSync(link).startsWith("versions/"), `the link names no version: ${readlinkSync(link)}`)
  assert.ok(existsSync(join(link, "@cmoniq", "cmoniq-logging", "redact-rules.tsv")), "the version has no rule file")

  rmSync(dir, { recursive: true, force: true })
})

test("the packing of a runtime without a gap is what keeps the rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-runtime-legacy-"))
  const runtimeDir = join(dir, "runtime")
  const reader = join(dir, "reader.mjs")
  writeFileSync(reader, READER)

  packRuntime({ runtimeDir, packages: [CMON_LOGGING] })
  const output = await runReader(reader, runtimeDir, 300, async () => {
    // The packing of an earlier version of the pack script: the runtime is removed and
    // copied again, so a reader that starts in between finds no rules. The runtime is
    // removed after the reader has loaded the package and before it uses it.
    await sleep(150)
    rmSync(runtimeDir, { recursive: true, force: true })
    await sleep(300)
    legacyPack(runtimeDir)
  })

  assert.ok(
    output.stdout.includes("[REDACTION FAILED]"),
    `the reader should have found the gap of the old packing: ${output.stdout}`,
  )

  rmSync(dir, { recursive: true, force: true })
})

/**
 * Runs the reader of a runtime.
 *
 * The `during` callback runs while the reader works, so a pack can happen in between.
 */
async function runReader(
  reader: string,
  runtimeDir: string,
  delay = 30,
  during?: () => Promise<void>,
): Promise<{ stdout: string; stderr: string }> {
  const module = pathToFileURL(join(runtimeDir, "node_modules", "@cmoniq", "cmoniq-logging", "dist", "src", "index.js")).href
  const running = execFileAsync(process.execPath, [reader, module, String(delay)])
  if (during) await during()
  const { stdout, stderr } = await running
  return { stdout, stderr }
}

/** Copies the packages into a runtime the way the pack script did before the swap. */
function legacyPack(runtimeDir: string): void {
  const target = join(runtimeDir, "node_modules", "@cmoniq", "cmoniq-logging")
  cpSync(CMON_LOGGING.built, join(target, "dist", "src"), { recursive: true })
  cpSync(CMON_LOGGING.rules!, join(target, "redact-rules.tsv"))
  writeFileSync(
    join(target, "package.json"),
    `${JSON.stringify({ name: "@cmoniq/cmoniq-logging", private: true, type: "module", main: "./dist/src/index.js" })}\n`,
  )
}

/** Waits for the given number of milliseconds. */
function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}
