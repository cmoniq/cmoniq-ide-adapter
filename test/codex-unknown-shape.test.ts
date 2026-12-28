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

test("a payload without its session id is dropped with a WARN line that names IDE, version and field (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })
  const { session_id: _dropped, ...payload } = readCodexPayload("0.177.4", "prompt.json")

  const result = await runHook({ adapter, tools: [], payload, logger })
  logger.close(0)

  strictEqual(result.stdout, "", "Codex reads nothing")
  strictEqual(result.event, undefined, "the event is dropped")
  const archive = readArchive(dir)
  ok(archive.includes("WARN"), `the log records a WARN line: ${archive}`)
  ok(archive.includes("missing_field=session_id"), `the line names the field: ${archive}`)
  ok(archive.includes("ide=codex"), `the line names the agentic IDE: ${archive}`)
  ok(archive.includes("version=0.177.4"), `the line names the version: ${archive}`)
  ok(archive.includes("payload_kind=UserPromptSubmit"), `the line names the hook kind: ${archive}`)
  ok(archive.includes("present_keys="), `the line lists the keys present on the payload: ${archive}`)
})

test("a payload with a renamed session_id field is dropped with a WARN line naming IDE, version and missing field (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })
  const { session_id, ...rest } = readCodexPayload("0.177.4", "prompt.json")
  const renamed = { ...rest, session_identifier: session_id }

  const result = await runHook({ adapter, tools: [], payload: renamed, logger })
  logger.close(0)

  strictEqual(result.stdout, "", "Codex reads nothing")
  strictEqual(result.event, undefined, "the event is dropped")
  const archive = readArchive(dir)
  ok(archive.includes("WARN"), `the log records a WARN line: ${archive}`)
  ok(archive.includes("ide=codex"), `the line names the agentic IDE: ${archive}`)
  ok(archive.includes("version=0.177.4"), `the line names the version: ${archive}`)
  ok(archive.includes("missing_field=session_id"), `the line names the missing field: ${archive}`)
})

test("a model request is dropped through runHook with a WARN line naming IDE, version and hook_event_name (SRQ-AIA-004)", async () => {
  for (const file of ["model-request-before.json", "model-request-after.json"]) {
    const payload = readCodexPayload("0.177.4", file)
    const translation = translateCodexPayload(payload)
    ok(!translation.ok, `${file} carries no event`)
    ok(translation.detail?.includes("not one of the hooks"), `${file}: ${translation.detail}`)

    const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
    const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })
    const result = await runHook({ adapter, tools: [], payload, logger })
    logger.close(0)

    strictEqual(result.stdout, "", `${file}: Codex reads nothing`)
    strictEqual(result.event, undefined, `${file}: the event is dropped`)
    const archive = readArchive(dir)
    ok(archive.includes("WARN"), `${file}: records WARN line: ${archive}`)
    ok(archive.includes("ide=codex"), `${file}: names ide=codex: ${archive}`)
    ok(archive.includes("version=0.177.4"), `${file}: names version=0.177.4: ${archive}`)
    ok(archive.includes("missing_field=hook_event_name"), `${file}: names missing_field: ${archive}`)
  }
})
