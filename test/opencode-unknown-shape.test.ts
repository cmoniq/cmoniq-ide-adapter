import { mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createOpenCodeAdapter } from "../src/adapters/opencode.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import { readOpenCodePayload } from "./payloads.js"

const adapter = createOpenCodeAdapter({})

/** The archive of a run: cmon-logging writes it into the `_clog` folder it was given. */
function readArchive(dir: string): string {
  const clogDir = join(dir, "_clog")
  return readdirSync(clogDir)
    .filter((file) => file.endsWith(".log"))
    .map((file) => readFileSync(join(clogDir, file), "utf8"))
    .join("\n")
}

test("a payload of an unknown shape drops the event (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })

  const result = await runHook({
    adapter,
    tools: [],
    payload: readOpenCodePayload("prompt-renamed-session-id.json"),
    logger,
  })
  logger.close(0)

  strictEqual(result.stdout, "", "the agentic IDE reads nothing")
  strictEqual(result.event, undefined, "the event is dropped")
})

test("the line about an unknown shape names the agentic IDE, its version and the field (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })

  await runHook({
    adapter,
    tools: [],
    payload: readOpenCodePayload("prompt-renamed-session-id.json"),
    logger,
  })
  logger.close(0)

  const archive = readArchive(dir)
  ok(archive.includes("missing_field=sessionID"), `the line names the field: ${archive}`)
  ok(archive.includes("ide=opencode"), `the line names the agentic IDE: ${archive}`)
  ok(archive.includes("version=2.5.1"), `the line names the version: ${archive}`)
  ok(archive.includes("payload_kind=prompt"), `the line names the hook kind: ${archive}`)
  ok(archive.includes("present_keys="), `the line lists the keys present on the payload: ${archive}`)
})
