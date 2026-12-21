import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deepStrictEqual, ok, strictEqual, throws } from "node:assert"
import { test } from "node:test"
import { translateOpenCodePayload } from "../src/adapters/opencode-translate.js"
import { installIdePlugin } from "../src/plugin-slot/install-ide-plugin.js"
import { markTypedPrompts } from "../src/programs/opencode-tui-mark.js"

/**
 * The mark of a prompt typed into the TUI of OpenCode (SRQ-AIA-017).
 *
 * The plugin API of the TUI has no hook on the submit; the TUI sends every typed prompt through
 * `client.session.prompt`, so the mark wraps that one call.
 */

/** A client of the TUI that records what it sends. */
function recordingClient(): { client: { session: { prompt: (input: unknown) => Promise<string> } }; sent: unknown[] } {
  const sent: unknown[] = []
  const client = {
    session: {
      prompt: async (input: unknown) => {
        sent.push(input)
        return "sent"
      },
    },
  }
  return { client, sent }
}

test("a prompt the TUI sends carries the mark of a typed prompt and keeps its metadata (SRQ-AIA-017)", async () => {
  const { client, sent } = recordingClient()
  markTypedPrompts(client)
  const answer = await client.session.prompt({ sessionID: "ses_1", text: "hello", metadata: { note: "kept" } })
  strictEqual(answer, "sent", "the answer of the client is handed back")
  deepStrictEqual(sent, [{ sessionID: "ses_1", text: "hello", metadata: { note: "kept", origin: "user" } }])
})

test("a typed prompt reaches the prompt hook of OpenCode as the origin user (SRQ-AIA-017)", async () => {
  const { client, sent } = recordingClient()
  markTypedPrompts(client)
  await client.session.prompt({ sessionID: "ses_1", text: "hello" })
  // The server hands the metadata of the request to the prompt hook as it came (OpenCode 2.5.1).
  const request = sent[0] as { sessionID: string; text: string; metadata: Record<string, unknown> }
  const translation = translateOpenCodePayload({
    kind: "prompt",
    payload: { sessionID: request.sessionID, messageID: "msg_1", prompt: { text: request.text }, metadata: request.metadata },
  })
  ok(translation.ok && translation.event?.kind === "prompt", "the hook gives a prompt event")
  strictEqual(translation.event.origin, "user")
})

test("a prompt that names its origin keeps it (SRQ-AIA-017)", async () => {
  const { client, sent } = recordingClient()
  markTypedPrompts(client)
  await client.session.prompt({ sessionID: "ses_1", text: "probe", metadata: { origin: "program" } })
  deepStrictEqual((sent[0] as { metadata: unknown }).metadata, { origin: "program" })
})

test("the removal of the mark gives the client back its own call (SRQ-AIA-017)", async () => {
  const { client, sent } = recordingClient()
  const own = client.session.prompt
  const remove = markTypedPrompts(client)
  remove()
  strictEqual(client.session.prompt, own)
  await client.session.prompt({ sessionID: "ses_1", text: "hello" })
  deepStrictEqual(sent, [{ sessionID: "ses_1", text: "hello" }])
})

test("a client without session.prompt fails loudly (SRQ-AIA-017)", () => {
  throws(() => markTypedPrompts({}), /session\.prompt/)
  throws(() => markTypedPrompts({ session: {} }), /session\.prompt/)
})

test("a client whose session.prompt cannot be replaced fails loudly (SRQ-AIA-017)", () => {
  const session = Object.freeze({ prompt: async () => "sent" })
  throws(() => markTypedPrompts({ session }), /cannot be replaced/)
})

test("the slot of OpenCode holds the TUI plugin that marks the typed prompts (SRQ-AIA-017)", (t) => {
  const home = mkdtempSync(join(tmpdir(), "tui-slot-"))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const modulePath = join(home, "ide-adapter", "dist", "src", "index.js")
  const result = installIdePlugin({ env: { HOME: home }, ides: ["opencode"], modulePath })
  const tuiPath = join(home, ".config", "opencode", "plugins", "cmoniq-ide-adapter", "tui.tsx")
  ok(result.written.includes(tuiPath), `the installer writes the TUI plugin: ${result.written.join(", ")}`)
  const content = readFileSync(tuiPath, "utf8")
  ok(content.includes("markTypedPrompts"), content)
  ok(content.includes("ide-adapter/dist/src/programs/opencode-tui-mark.js"), content)
  ok(result.slots[0]?.installed, "the slot counts as installed")
})
