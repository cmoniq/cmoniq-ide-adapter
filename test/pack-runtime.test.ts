import { strict as assert } from "node:assert"
import { execFile, spawn } from "node:child_process"
import { cpSync, existsSync, lstatSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"
import { packRuntime, type PackedPackage } from "../src/pack/runtime.js"

const execFileAsync = promisify(execFile)

/** Resolves the installed root of an ESM package without requiring an exported package.json. */
function packageRootOf(specifier: string): string {
  let dir = dirname(fileURLToPath(import.meta.resolve(specifier)))
  while (!existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`could not locate package.json for ${specifier}`)
    dir = parent
  }
  return dir
}

/** The folder of the packages of the repository, one level above the interface. */
const PROJECTS = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..")

/** The package of the redaction, resolved via sibling checkout or installed npm dependency. */
const CMON_LOGGING_ROOT = packageRootOf("@cmoniq/cmoniq-logging")

const MONOREPO_RULES = join(PROJECTS, "redactor", "redact-rules.tsv")

/** The cmon-logging package as the pack script packs it. */
const CMON_LOGGING: PackedPackage = {
  name: "@cmoniq/cmoniq-logging",
  built: join(CMON_LOGGING_ROOT, "dist", "src"),
  manifest: join(CMON_LOGGING_ROOT, "package.json"),
  rules: existsSync(MONOREPO_RULES) ? MONOREPO_RULES : join(CMON_LOGGING_ROOT, "dist", "src", "redact-rules.tsv"),
}

/**
 * The reader of a runtime: it loads the package of the redaction and writes a line.
 *
 * The rules of the redaction are read on the first use, so the reader waits between the load
 * and the use - a pack that swaps the runtime in between is exactly what has to stay safe.
 */
const READER = `const url = process.argv[2]
const mode = process.argv[3] ?? "0"
const mod = await import(url)
if (mode === "--wait-stdin") {
  process.stdout.write("READY\\n")
  await new Promise((resolve) => {
    process.stdin.resume()
    process.stdin.once("end", resolve)
  })
} else {
  await new Promise((resolve) => setTimeout(resolve, Number(mode)))
}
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
  const moduleUrl = pathToFileURL(
    join(runtimeDir, "node_modules", "@cmoniq", "cmoniq-logging", "dist", "src", "index.js"),
  ).href
  const session = startSyncedReader(reader, moduleUrl)
  // Wait until the reader has finished importing the package before creating the legacy gap,
  // then release the reader inside the gap so it attempts to read the removed rules file.
  await session.ready
  rmSync(runtimeDir, { recursive: true, force: true })
  const output = await session.release()
  legacyPack(runtimeDir)

  assert.ok(
    output.stdout.includes("[REDACTION FAILED]"),
    `the reader should have found the gap of the old packing: ${output.stdout}`,
  )

  rmSync(dir, { recursive: true, force: true })
})

/**
 * Runs the reader of a runtime.
 */
async function runReader(
  reader: string,
  runtimeDir: string,
  delay = 30,
): Promise<{ stdout: string; stderr: string }> {
  const module = pathToFileURL(join(runtimeDir, "node_modules", "@cmoniq", "cmoniq-logging", "dist", "src", "index.js")).href
  const { stdout, stderr } = await execFileAsync(process.execPath, [reader, module, String(delay)])
  return { stdout, stderr }
}

/**
 * Spawns a reader that pauses after importing the module and prints READY until stdin closes.
 */
function startSyncedReader(
  reader: string,
  moduleUrl: string,
): { ready: Promise<void>; release: () => Promise<{ stdout: string; stderr: string }> } {
  const child = spawn(process.execPath, [reader, moduleUrl, "--wait-stdin"], {
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stdout = ""
  let stderr = ""
  let resolveReady!: () => void
  let rejectReady!: (err: Error) => void
  let readySettled = false
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  const finished = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
    child.stdout.setEncoding("utf8")
    child.stderr.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk
      if (!readySettled && stdout.includes("READY\n")) {
        readySettled = true
        resolveReady()
      }
    })
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk
    })
    child.on("error", (err) => {
      if (!readySettled) {
        readySettled = true
        rejectReady(err)
      }
      reject(err)
    })
    child.on("close", (code) => {
      if (code !== 0) {
        const err = new Error(`reader exited with code ${code}: ${stderr || stdout}`)
        if (!readySettled) {
          readySettled = true
          rejectReady(err)
        }
        reject(err)
        return
      }
      if (!readySettled) {
        readySettled = true
        rejectReady(new Error(`reader exited before READY: ${stderr || stdout}`))
      }
      resolve({ stdout, stderr })
    })
  })
  return {
    ready,
    release: () => {
      child.stdin.end()
      return finished
    },
  }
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
