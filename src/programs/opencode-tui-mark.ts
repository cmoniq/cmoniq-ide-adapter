import { OPENCODE_ORIGIN_KEY } from "../adapters/opencode-prompt-marks.js"

/**
 * The mark of a prompt typed into the TUI of OpenCode (SRQ-AIA-017).
 *
 * The TUI sends every prompt of its input field - sent or queued - through
 * `client.session.prompt`, and the server hands the metadata of that request to the prompt hook
 * as it came. Wrapping that one call therefore marks every typed prompt, and a prompt that a
 * program sends through the API stays unmarked unless the program marks it itself.
 *
 * NOTE: the plugin API of the TUI (SDK 2.3.0) names no hook on the submit of a prompt; the mark
 * wraps a method of the client the TUI hands its plugins. The wrap fails loudly when an update of
 * OpenCode removes the method or freezes the client, so the mark never vanishes in silence.
 */

/** A request of `session.prompt`, as far as the mark reads it. */
interface PromptRequest {
  readonly metadata?: unknown
  readonly [key: string]: unknown
}

/** The call of the client that sends a prompt. */
type SendPrompt = (request: PromptRequest, ...rest: unknown[]) => unknown

/**
 * Mark every prompt the TUI sends through the client as typed by the developer.
 *
 * A request that names its origin keeps it. The answer is the removal of the mark.
 */
export function markTypedPrompts(client: unknown): () => void {
  const session = (client as { session?: Record<string, unknown> } | null | undefined)?.session
  const send = session?.prompt
  if (!session || typeof send !== "function") {
    throw new Error(
      "ide-adapter cannot mark the typed prompts of OpenCode: the client of the TUI has no session.prompt (SRQ-AIA-017)",
    )
  }
  const sendPrompt = send as SendPrompt
  const marked: SendPrompt = (request, ...rest) => {
    const metadata = isRecord(request?.metadata) ? request.metadata : {}
    const origin = metadata[OPENCODE_ORIGIN_KEY] ?? "user"
    return sendPrompt.call(session, { ...request, metadata: { ...metadata, [OPENCODE_ORIGIN_KEY]: origin } }, ...rest)
  }
  try {
    session.prompt = marked
  } catch {
    // A frozen client throws in strict mode; the check below names the failure.
  }
  if (session.prompt !== marked) {
    throw new Error(
      "ide-adapter cannot mark the typed prompts of OpenCode: session.prompt of the TUI client cannot be replaced (SRQ-AIA-017)",
    )
  }
  return () => {
    if (session.prompt === marked) session.prompt = send
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
