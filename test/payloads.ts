import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/**
 * The folder of the payloads of Claude Code 2.1.340.
 *
 * The fixtures live in the source tree; the compiled test runs in `dist/test`, so the path
 * is resolved from the file of this module.
 */
const PAYLOAD_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "test",
  "payloads",
  "claude-code",
  "2.1.340",
)

/** A payload of Claude Code 2.1.340, as it was recorded. */
export function readClaudeCodePayload(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(PAYLOAD_DIR, name), "utf8")) as Record<string, unknown>
}

/**
 * The folder of the payloads of OpenCode 2.5.1.
 */
const OPENCODE_PAYLOAD_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "test",
  "payloads",
  "opencode",
  "2.5.1",
)

/** A payload of OpenCode 2.5.1, as it was recorded. */
export function readOpenCodePayload(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(OPENCODE_PAYLOAD_DIR, name), "utf8")) as Record<string, unknown>
}

/**
 * The folder of the payloads of Antigravity 1.5.27.
 */
const ANTIGRAVITY_PAYLOAD_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "test",
  "payloads",
  "antigravity",
  "1.5.27",
)

/** A payload of Antigravity 1.5.27, as it was recorded. */
export function readAntigravityPayload(name: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(ANTIGRAVITY_PAYLOAD_DIR, name), "utf8"),
  ) as Record<string, unknown>
}

/** The versions of Codex the payloads were recorded from: the CLI and the ChatGPT desktop app. */
export const CODEX_PAYLOAD_VERSIONS = ["0.177.4", "0.178.0-alpha.5"] as const

/** A payload of Codex, as it was recorded from the front end of that version. */
export function readCodexPayload(
  version: (typeof CODEX_PAYLOAD_VERSIONS)[number],
  name: string,
): Record<string, unknown> {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "payloads", "codex", version)
  return JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, unknown>
}
