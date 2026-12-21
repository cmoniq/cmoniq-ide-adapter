import { createHash } from "node:crypto"
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs"
import { basename, join, resolve, sep } from "node:path"
import { homeDir as homeOf, xdgStateHome } from "@cmoniq/cmoniq-config"
import { asRecord, readString } from "./claude-code-translate.js"

// A successful write to stdout is only an offer. Check what the host appended after it.
// Bound the read and retain digests only. An absent observation never counts as success.
const MAX_SCAN = 512 * 1024
const MAX_PENDING = 8
const digest = (text: string) => createHash("sha256").update(text).digest("hex")
const marks = (text: string) => (text.match(/cmon-rizzstructions-[a-f0-9]{12}/g) ?? []).map(digest)
interface Offer {
  offset: number
  bytes: number
  hash: string
  mark?: string
}
interface Receipts {
  pending: Offer[]
  last?: { status: "confirmed" | "truncated" | "unverified"; bytes: number; hash: string }
}

function inspect(file: string, size: number, offer: Offer) {
  if (size < offer.offset) return "unverified"
  if (size === offer.offset) return
  const buffer = Buffer.alloc(Math.min(MAX_SCAN, size - offer.offset))
  const fd = openSync(file, "r")
  try {
    const length = readSync(fd, buffer, 0, buffer.length, offer.offset)
    for (const line of buffer.toString("utf8", 0, length).split("\n")) {
      if (!line.includes('"developer"')) continue
      try {
        const { type, payload } = JSON.parse(line)
        if (type !== "response_item" || payload?.type !== "message" || payload.role !== "developer") continue
        for (const part of payload.content) {
          if (part.type !== "input_text" || typeof part.text !== "string") continue
          if (digest(part.text) === offer.hash) return "confirmed"
          if (offer.mark && part.text.startsWith("Warning: truncated output") && marks(part.text).includes(offer.mark)) {
            return "truncated"
          }
        }
      } catch { /* an incomplete record may be complete on the next hook */ }
    }
    if (size - offer.offset >= MAX_SCAN) return "unverified"
  } finally {
    closeSync(fd)
  }
}

export function contextReceipt(input: unknown, env: NodeJS.ProcessEnv, answer?: unknown): void {
  try {
    const data = asRecord(input)
    if (!data) return
    const session = readString(data, "session_id")
    const file = readString(data, "transcript_path")
    if (!session || !/^[a-zA-Z0-9_-]+$/.test(session) || !file) return
    const home = homeOf(env)
    const sessions = resolve(env.CODEX_HOME || join(home, ".codex"), "sessions")
    if (!resolve(file).startsWith(sessions + sep) || !basename(file).endsWith("-" + session + ".jsonl")) return
    const dir = join(xdgStateHome(env), "ide-adapter/codex-receipts")
    const path = join(dir, session + ".json")
    const text = asRecord(asRecord(answer)?.hookSpecificOutput)?.additionalContext
    const adding = typeof text === "string" && text.length > 0
    if (!adding && !existsSync(path)) return
    const records: Receipts = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : { pending: [] }
    if (!adding && !records.pending.length) return
    const stat = statSync(file)
    if (!stat.isFile()) return
    if (adding) {
      records.pending.push({ offset: stat.size, bytes: Buffer.byteLength(text), hash: digest(text), mark: marks(text)[0] })
      if (records.pending.length > MAX_PENDING) {
        const { bytes, hash } = records.pending.shift()!
        records.last = { status: "unverified", bytes, hash }
      }
    } else {
      const pending = records.pending.filter(offer => {
        const status = inspect(file, stat.size, offer)
        if (!status) return true
        records.last = { status, bytes: offer.bytes, hash: offer.hash }
        return false
      })
      if (pending.length === records.pending.length) return
      records.pending = pending
    }
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = path + "." + process.pid
    writeFileSync(tmp, JSON.stringify(records), { mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    // A missing transcript or read-only state directory must never prevent an IDE action.
  }
}
