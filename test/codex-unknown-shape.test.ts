import { mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createCodexAdapter, translateCodexPayload } from "../src/adapters/codex.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import { readCodexPayload } from "./payloads.js"

const adapter = createCodexAdapter()

/** The archive of a run: cmon-logging writes it into the `_clog` folder of the folder it was given. */
function readArchive(dir: string): string {
  const clogDir = join(dir, "_clog")
  return readdirSync(clogDir)
    .filter((file) => file.endsWith(".log"))
    .map((file) => readFileSync(join(clogDir, file), "utf8"))
    .join("\n")
}

test("a payload without its session id is dropped with a line that names IDE, version and field (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })
  const { session_id: _dropped, ...payload } = readCodexPayload("0.177.4", "prompt.json")

  const result = await runHook({ adapter, tools: [], payload, logger })
  logger.close(0)

  strictEqual(result.stdout, "", "Codex reads nothing")
  strictEqual(result.event, undefined, "the event is dropped")
  const archive = readArchive(dir)
  ok(archive.includes("missing_field=session_id"), `the line names the field: ${archive}`)
  ok(archive.includes("ide=codex"), `the line names the agentic IDE: ${archive}`)
  ok(archive.includes("version=0.177.4"), `the line names the version: ${archive}`)
})

test("a model request is a hook the interface does not use (SRQ-AIA-004)", () => {
  for (const file of ["model-request-before.json", "model-request-after.json"]) {
    const translation = translateCodexPayload(readCodexPayload("0.177.4", file))
    ok(!translation.ok, `${file} carries no event`)
    ok(translation.detail?.includes("not one of the hooks"), `${file}: ${translation.detail}`)
  }
})
