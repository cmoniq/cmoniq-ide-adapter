import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { afterEach, describe, it } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..")
const BUILD_SCRIPT = join(PACKAGE_ROOT, "scripts", "build_atomic.mjs")
const WORKSPACE_NODE_MODULES = resolve(PACKAGE_ROOT, "..", "..", "node_modules")

const tempDirs: string[] = []
function makeFixturePackage(): string {
  const dir = mkdtempSync(join(tmpdir(), "ide-adapter-atomic-build-"))
  tempDirs.push(dir)
  mkdirSync(join(dir, "src"), { recursive: true })
  mkdirSync(join(dir, "test"), { recursive: true })
  symlinkSync(WORKSPACE_NODE_MODULES, join(dir, "node_modules"))
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture-atomic", type: "module", main: "./dist/src/index.js" }),
  )
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        outDir: "dist",
        rootDir: ".",
        strict: true,
        declaration: true,
        sourceMap: true,
        skipLibCheck: true,
      },
      include: ["src/**/*.ts", "test/**/*.ts"],
    }),
  )
  writeFileSync(join(dir, "src", "helper.ts"), 'export const VERSION = "v1"\n')
  writeFileSync(join(dir, "src", "index.ts"), 'import { VERSION } from "./helper.js"\nexport function label(): string { return `ok:${VERSION}` }\n')
  writeFileSync(join(dir, "src", "cli.ts"), '#!/usr/bin/env node\nimport { label } from "./index.js"\nconsole.log(label())\n')
  writeFileSync(join(dir, "test", "smoke.test.ts"), 'export const smoke = true\n')
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe("SRQ-AIA-006: atomic dist/src rebuilds without missing-module gaps", () => {
  it("keeps dist/src/index.js continuously importable for concurrent readers during repeated rebuilds", async () => {
    const pkg = makeFixturePackage()
    await execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg])

    const indexUrl = pathToFileURL(join(pkg, "dist", "src", "index.js")).href
    const readerCode = `const m = await import(${JSON.stringify(indexUrl)}); console.log(m.label())`

    // Start repeated concurrent readers while firing 3 back-to-back rebuilds.
    let stopReading = false
    const failures: string[] = []
    let successes = 0

    const readerLoop = async () => {
      while (!stopReading) {
        try {
          const { stdout } = await execFileAsync(process.execPath, ["--input-type=module", "-e", readerCode])
          if (!/^ok:v[1-4]$/.test(stdout.trim())) {
            failures.push(`unexpected output: ${stdout.trim()}`)
          } else {
            successes += 1
          }
        } catch (err) {
          failures.push(err instanceof Error ? err.message : String(err))
        }
      }
    }

    const readers = [readerLoop(), readerLoop(), readerLoop()]
    for (const ver of ["v2", "v3", "v4"]) {
      writeFileSync(join(pkg, "src", "helper.ts"), `export const VERSION = "${ver}"\n`)
      await execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg])
    }
    stopReading = true
    await Promise.all(readers)

    assert.equal(failures.length, 0, `concurrent readers failed during rebuild:\n${failures.join("\n")}`)
    assert.ok(successes >= 6, `expected at least 6 concurrent reads, got ${successes}`)
  })

  it("prunes stale emitted files, preserves build-identity.json, and marks dist/src/cli.js executable", async () => {
    const pkg = makeFixturePackage()
    await execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg])

    const stamp = '{"identity":"abc123"}\n'
    writeFileSync(join(pkg, "dist", "src", "build-identity.json"), stamp)
    writeFileSync(join(pkg, "dist", "src", "obsolete.js"), "export {}\n")
    mkdirSync(join(pkg, "dist", "src", "stale-nested"), { recursive: true })
    writeFileSync(join(pkg, "dist", "src", "stale-nested", "gone.js"), "export {}\n")
    writeFileSync(join(pkg, "dist", "test", "old.test.js"), "export {}\n")

    await execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg])

    assert.equal(existsSync(join(pkg, "dist", "src", "obsolete.js")), false)
    assert.equal(existsSync(join(pkg, "dist", "src", "stale-nested")), false)
    assert.equal(existsSync(join(pkg, "dist", "test", "old.test.js")), false)
    assert.equal(readFileSync(join(pkg, "dist", "src", "build-identity.json"), "utf8"), stamp)
    assert.ok((statSync(join(pkg, "dist", "src", "cli.js")).mode & 0o111) !== 0, "dist/src/cli.js must be executable")
  })

  it("leaves existing dist/src intact and cleans staging dirs when TypeScript compilation fails", async () => {
    const pkg = makeFixturePackage()
    await execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg])
    const before = readFileSync(join(pkg, "dist", "src", "index.js"), "utf8")

    writeFileSync(join(pkg, "src", "helper.ts"), "export const VERSION: number = 'broken'\n")
    await assert.rejects(() => execFileAsync(process.execPath, [BUILD_SCRIPT, "--root", pkg]))

    assert.equal(readFileSync(join(pkg, "dist", "src", "index.js"), "utf8"), before)
    const leftoverStages = readdirSync(join(pkg, "dist")).filter((name) => name.startsWith(".stage-"))
    assert.deepEqual(leftoverStages, [])
  })

  it("wires ide-adapter package.json build to scripts/build_atomic.mjs without rm -rf dist/src", () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")) as {
      scripts?: Record<string, string>
    }
    assert.equal(pkg.scripts?.build, "node scripts/build_atomic.mjs")
  })
})
