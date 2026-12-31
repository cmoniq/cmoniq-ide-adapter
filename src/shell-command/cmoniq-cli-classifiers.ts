/**
 * Three-class classifiers for Cmoniq ecosystem CLIs (`quotapus`, `squirrelevant`, `tracehound`,
 * `rizzstructions`, `ide-adapter`, `wotter`).
 */

import {
  extractPositionals,
  HELP_FLAGS,
  type CommandClassifier,
  type ShellCommandClass,
} from "./shell-command-class.js"

const QUOTAPUS_VALUE_FLAGS = new Set([
  "--config", "--rating", "--category", "--summary", "--origin", "--start", "--end", "--reason",
  "--id", "--priority", "--priorities-json", "--chain", "--project", "--model", "--task",
  "--machine", "--subscription", "--opencode-db", "--claude-dir", "--provider", "--interval",
  "--env-file", "--for", "--until", "--since", "--limit", "--pool",
])
const QUOTAPUS_READ_SUBCOMMANDS = new Set(["check", "limits", "doctor", "help", "version"])
const QUOTAPUS_WRITE_SUBCOMMANDS = new Set(["serve", "init", "update", "uninstall"])
const TELEMETRY_READ_VERBS = new Set(["status", "preview"])
const TELEMETRY_WRITE_VERBS = new Set(["enable", "mute", "disable", "reset-id"])

function classifyQuotapus(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg)) || (args.length === 1 && args[0] === "-V")) return "read"
  const [sub, verb] = extractPositionals(args, QUOTAPUS_VALUE_FLAGS, 2)
  if (sub === undefined || QUOTAPUS_READ_SUBCOMMANDS.has(sub)) return "read"
  if (QUOTAPUS_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "advise") return verb === undefined ? "read" : verb === "dismiss" ? "write" : "uncertain"
  if (sub === "unreserved") return verb === "list" ? "read" : verb === "add" || verb === "remove" ? "write" : "uncertain"
  if (sub === "telemetry") {
    if (verb === undefined || TELEMETRY_READ_VERBS.has(verb)) return "read"
    return TELEMETRY_WRITE_VERBS.has(verb) ? "write" : "uncertain"
  }
  if (sub === "feedback") return !args.includes("--send") && args.includes("--dry-run") ? "read" : "write"
  if (sub === "sync-activity") return args.includes("--dry-run") ? "read" : "write"
  if (sub === "sync-quota") {
    if (verb === "install" || verb === "uninstall") return "write"
    return args.includes("--dry-run") ? "read" : "write"
  }
  return "uncertain"
}

const SQUIRRELEVANT_VALUE_FLAGS = new Set([
  "--config", "--port", "--upstream-openai", "--upstream-anthropic", "--ide", "--rating",
  "--category", "--summary", "--origin",
])
const SQUIRRELEVANT_READ_SUBCOMMANDS = new Set(["check", "recall", "doctor", "help", "version"])
const SQUIRRELEVANT_WRITE_SUBCOMMANDS = new Set(["serve", "init", "update", "uninstall"])

function classifySquirrelevant(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg)) || (args.length === 1 && args[0] === "-V")) return "read"
  const [sub, verb] = extractPositionals(args, SQUIRRELEVANT_VALUE_FLAGS, 2)
  if (sub === undefined || SQUIRRELEVANT_READ_SUBCOMMANDS.has(sub)) return "read"
  if (SQUIRRELEVANT_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "telemetry") {
    if (verb === undefined || TELEMETRY_READ_VERBS.has(verb)) return "read"
    return TELEMETRY_WRITE_VERBS.has(verb) ? "write" : "uncertain"
  }
  if (sub === "feedback") return !args.includes("--send") && args.includes("--dry-run") ? "read" : "write"
  return "uncertain"
}

const TRACEHOUND_READ_SUBCOMMANDS = new Set([
  "runs", "session", "trace", "problems", "summary", "export-diagnostics", "check-skill", "help", "version",
])
const TRACEHOUND_WRITE_SUBCOMMANDS = new Set(["install-skill", "remove-skill", "uninstall", "init", "update"])

function classifyTracehound(args: string[]): ShellCommandClass {
  const sub = args[0]
  if (sub === undefined) return "uncertain"
  if (HELP_FLAGS.has(sub) || TRACEHOUND_READ_SUBCOMMANDS.has(sub)) return "read"
  return TRACEHOUND_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const RIZZSTRUCTIONS_READ_SUBCOMMANDS = new Set(["onboard", "validate", "doctor", "packs", "trace", "version", "help"])
const RIZZSTRUCTIONS_WRITE_SUBCOMMANDS = new Set(["init", "update", "uninstall", "adopt", "unadopt", "focus", "ide"])
/** Strictly read-only `<group> <verb>` subcommands (`rizzplays list` compiles and stays a write). */
const RIZZSTRUCTIONS_READ_GROUP_VERBS: Readonly<Record<string, ReadonlySet<string>>> = {
  targets: new Set(["list", "test", "describe"]),
  reminder: new Set(["list"]),
  domain: new Set(["list"]),
  skill: new Set(["list"]),
  rizzplays: new Set(["show"]),
}
const RIZZSTRUCTIONS_WRITE_GROUP_VERBS: Readonly<Record<string, ReadonlySet<string>>> = {
  targets: new Set(["set", "remove"]),
  reminder: new Set(["set", "remove"]),
  domain: new Set(["enable", "disable"]),
  skill: new Set(["set", "remove"]),
  rizzplays: new Set(["list", "compile", "build"]),
}
const RIZZSTRUCTIONS_VALUE_FLAGS = new Set([
  "--config", "--id", "--dir", "--path", "--repo", "--text", "--file", "--session", "--tail", "--log", "--surface",
])

function classifyRizzstructions(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub, verb] = extractPositionals(args, RIZZSTRUCTIONS_VALUE_FLAGS, 2)
  if (sub === undefined) return "uncertain"
  if (RIZZSTRUCTIONS_READ_SUBCOMMANDS.has(sub)) return "read"
  if (RIZZSTRUCTIONS_WRITE_SUBCOMMANDS.has(sub)) return "write"
  const readVerbs = RIZZSTRUCTIONS_READ_GROUP_VERBS[sub]
  if (readVerbs && verb !== undefined) {
    if (readVerbs.has(verb)) return "read"
    if (RIZZSTRUCTIONS_WRITE_GROUP_VERBS[sub]?.has(verb)) return "write"
  }
  return "uncertain"
}

const IDE_ADAPTER_READ_SUBCOMMANDS = new Set(["doctor", "version", "help"])
const IDE_ADAPTER_WRITE_SUBCOMMANDS = new Set(["pack", "install", "uninstall", "daemon"])
const IDE_ADAPTER_READ_GROUP_VERBS: Readonly<Record<string, ReadonlySet<string>>> = {
  tools: new Set(["status", "list"]),
  mcp: new Set(["status", "list"]),
  hooks: new Set(["status", "list"]),
  permissions: new Set(["status", "list"]),
  settings: new Set(["status", "list"]),
  quota: new Set(["status"]),
}
const IDE_ADAPTER_WRITE_GROUP_VERBS = new Set([
  "register", "unregister", "sync", "wire", "unwire", "install", "uninstall", "approve", "remove", "reset",
])
const IDE_ADAPTER_VALUE_FLAGS = new Set(["--ide", "--config", "--dir", "--repo", "--home", "--format", "--machine"])

function classifyIdeAdapter(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub, verb] = extractPositionals(args, IDE_ADAPTER_VALUE_FLAGS, 2)
  if (sub === undefined) return "uncertain"
  if (IDE_ADAPTER_READ_SUBCOMMANDS.has(sub)) return "read"
  if (IDE_ADAPTER_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "quota" && verb === "ingest") {
    return args.includes("--dry-run") || args.includes("--stdout") || args.includes("--print-status") ? "read" : "write"
  }
  const readVerbs = IDE_ADAPTER_READ_GROUP_VERBS[sub]
  if (readVerbs && verb !== undefined) {
    if (readVerbs.has(verb)) return "read"
    if (IDE_ADAPTER_WRITE_GROUP_VERBS.has(verb)) return "write"
  }
  return "uncertain"
}

const WOTTER_READ_SUBCOMMANDS = new Set(["status", "check", "help", "version"])
const WOTTER_WRITE_SUBCOMMANDS = new Set(["update", "serve", "install", "uninstall", "init", "start", "stop", "restart"])

function classifyWotter(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, new Set(["--config", "-c"]), 1)
  if (sub === undefined) return "uncertain"
  if (WOTTER_READ_SUBCOMMANDS.has(sub)) return "read"
  return WOTTER_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

export const CMONIQ_CLI_CLASSIFIERS: Readonly<Record<string, CommandClassifier>> = {
  quotapus: classifyQuotapus,
  squirrelevant: classifySquirrelevant,
  tracehound: classifyTracehound,
  rizzstructions: classifyRizzstructions,
  "ide-adapter": classifyIdeAdapter,
  wotter: classifyWotter,
}
