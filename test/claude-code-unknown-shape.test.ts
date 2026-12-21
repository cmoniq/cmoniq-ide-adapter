import { mkdtempSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import { readClaudeCodePayload } from "./payloads.js"

const adapter = createClaudeCodeAdapter()

/**
 * The archive of a run: cmon-logging writes it into the `_clog` folder of the folder it was
 * given.
 */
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
    payload: readClaudeCodePayload("prompt-renamed-session-id.json"),
    logger,
  })
  logger.close(0)

  strictEqual(result.stdout, "", "the agentic IDE reads nothing")
  strictEqual(result.event, undefined, "the event is dropped")
})

test("the line about an unknown shape names the agentic IDE, its version and the field (SRQ-AIA-004)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agentic-ide-adapter-"))
  const logger = createInterfaceLogger({ name: "ide-adapter", dir, console: false })

  const result = await runHook({
    adapter,
    tools: [],
    payload: readClaudeCodePayload("prompt-renamed-session-id.json"),
    logger,
  })
  logger.close(0)

  strictEqual(result.event, undefined, "the event is dropped")
  const archive = readArchive(dir)
  ok(archive.includes("missing_field=session_id"), `the line names the field: ${archive}`)
  ok(archive.includes("ide=claude-code"), `the line names the agentic IDE: ${archive}`)
  ok(archive.includes("version=2.1.340"), `the line names the version: ${archive}`)
})
