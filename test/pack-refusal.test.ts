import { strict as assert } from "node:assert"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { packRuntime, type PackedPackage } from "../src/pack/runtime.js"

test("the packing of a runtime without a dependency names the dependency and the way out", () => {
  const dir = mkdtempSync(join(tmpdir(), "pack-refusal-"))
  const packageDir = join(dir, "package")
  const built = join(packageDir, "dist", "src")
  mkdirSync(built, { recursive: true })
  writeFileSync(join(built, "index.js"), "export const answer = 1\n")
  const manifest = join(packageDir, "package.json")
  writeFileSync(
    manifest,
    `${JSON.stringify({
      name: "@cmoniq/cmoniq-sample",
      version: "0.1.0",
      dependencies: { undici: "^6.21.0" },
    })}\n`,
  )
  const pack: PackedPackage = { name: "@cmoniq/cmoniq-sample", built, manifest }

  assert.throws(
    () => packRuntime({ runtimeDir: join(dir, "runtime"), packages: [pack] }),
    (error: Error) => {
      assert.ok(
        error.message.startsWith("ERROR: the dependency undici (^6.21.0) is missing in"),
        `the refusal does not open with the verdict and the cause: ${error.message}`,
      )
      assert.ok(
        error.message.includes(join(packageDir, "node_modules")),
        `the refusal does not name the place it looked in: ${error.message}`,
      )
      assert.ok(
        error.message.includes("The runtime of the plugin cannot be packed without it."),
        `the refusal does not say what did not happen: ${error.message}`,
      )
      assert.ok(
        error.message.includes(`To install it: cd ${packageDir} && npm install`),
        `the refusal does not name the way out: ${error.message}`,
      )
      return true
    },
  )

  rmSync(dir, { recursive: true, force: true })
})
