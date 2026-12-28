import { deepStrictEqual, ok, strictEqual } from "node:assert"
import { test } from "node:test"
import { createClaudeCodeAdapter } from "../src/adapters/claude-code.js"
import { createInterfaceLogger } from "../src/logging.js"
import { runHook } from "../src/runner.js"
import type { Tool } from "../src/tool.js"
import { readClaudeCodePayload } from "./payloads.js"

test("an observational hook reaches only the tools that watch the lifecycle (SRQ-AIA-008)", async () => {
  const asked: string[] = []
  const acting: Tool = {
    id: "acting-tool",
    handle: (event) => {
      asked.push(`acting:${event.kind}`)
      return [{ kind: "say", text: "the instruction" }]
    },
  }
  const watching: Tool = {
    id: "watching-tool",
    observational: true,
    handle: (event) => {
      asked.push(`watching:${event.kind}`)
      return []
    },
  }

  const result = await runHook({
    adapter: createClaudeCodeAdapter(),
    tools: [acting, watching],
    payload: readClaudeCodePayload("post-compact.json"),
    logger: createInterfaceLogger({ console: false }),
  })

  deepStrictEqual(asked, ["watching:observation"])
  strictEqual(result.stdout, "", "an observation carries nothing into the session")
})

test("the observation of a compaction names its trigger and its numbers (SRQ-AIA-008)", async () => {
  const payload = readClaudeCodePayload("post-compact.json")
  const translation = createClaudeCodeAdapter().translate(payload)
  ok(translation.ok, "the payload carries an event")
  const event = translation.event
  ok(event, "the payload carries an event")
  strictEqual(event.kind, "observation")
  strictEqual(event.hook, "PostCompact")
  strictEqual(event.metrics.trigger, "auto")
  strictEqual(event.metrics.landmarks, 2)
  strictEqual(event.metrics.recall_pointers, 1)
  strictEqual(
    event.metrics.summary_length,
    (payload.compact_summary as string).length,
    "the line carries the length of the summary, not its text",
  )
})

test("the observation of a compaction redacts a trigger it does not know", async () => {
  const payload = { ...readClaudeCodePayload("post-compact.json"), trigger: "the text of the session" }

  const translation = createClaudeCodeAdapter().translate(payload)
  ok(translation.ok, "the payload carries an event")
  const event = translation.event
  ok(event, "the payload carries an event")
  strictEqual(event.kind, "observation")
  strictEqual(event.metrics.trigger, "unknown")
})

test("the observation of a compaction counts compact SRQ-HRN-101 section and landmark markers", () => {
  const payload = {
    ...readClaudeCodePayload("post-compact.json"),
    compact_summary: [
      "Informative note to all agents: section rizzstructions.skill skill:demo cmon-rizzstructions-111111111111",
      "body",
      "Informative note to all agents: end cmon-rizzstructions-111111111111",
      "Informative note to all agents: landmark rattorney.message msg:1 cmon-rattorney-222222222222",
      "squirrelevant recall cmon-rizzstructions-111111111111",
    ].join("\n"),
  }
  const translation = createClaudeCodeAdapter().translate(payload)
  ok(translation.ok && translation.event?.kind === "observation")
  strictEqual(translation.event.metrics.landmarks, 2)
  strictEqual(translation.event.metrics.recall_pointers, 1)
})
