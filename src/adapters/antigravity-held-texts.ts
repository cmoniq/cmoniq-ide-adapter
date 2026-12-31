import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { stateHomeDir } from "../plugin-slot/slot-layout.js"
import { asRecord, readString } from "./antigravity-translate.js"

/**
 * The texts that wait for the next call of the model (SRQ-AIA-027).
 *
 * Antigravity takes no text at a tool call, but it takes one before every call of the model.
 * The hooks may run as short-lived processes, so a text of a tool call waits in a file of the
 * session until the hook of the next model call puts it into the session.
 */
const HELD_TEXTS_FOLDER = "ide-adapter/held-texts"

/** The hook Antigravity fires before every call of the model, not only the first of a turn. */
const BEFORE_MODEL_CALL = "PreInvocation"

function heldTextsFile(sessionId: string, env: NodeJS.ProcessEnv): string {
  return join(stateHomeDir(env), HELD_TEXTS_FOLDER, `${encodeURIComponent(sessionId)}.jsonl`)
}

/** Keep a text of a tool call until the next call of the model of the session. */
export function holdText(sessionId: string, text: string, env: NodeJS.ProcessEnv): void {
  const file = heldTextsFile(sessionId, env)
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  appendFileSync(file, `${JSON.stringify(text)}\n`, { encoding: "utf8", mode: 0o600 })
}

/** Take the held texts of the session, oldest first, when the payload comes before a model call. */
export function takeHeldTexts(payload: unknown, env: NodeJS.ProcessEnv): readonly string[] {
  const record = asRecord(payload)
  if (!record || readString(record, "hookEventName") !== BEFORE_MODEL_CALL) return []
  const sessionId = readString(record, "conversationId")
  if (!sessionId) return []
  const file = heldTextsFile(sessionId, env)
  // The rename hands the texts to one hook only, so no text is spoken twice.
  const taken = `${file}.${process.pid}`
  try {
    renameSync(file, taken)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return []
    throw error
  }
  const lines = readFileSync(taken, "utf8").split("\n")
  rmSync(taken, { force: true })
  return lines.filter((line) => line.length > 0).map((line) => JSON.parse(line) as string)
}
