/**
 * Three-class classifiers for systemd, Linux inspection, archive, and crypto CLIs.
 */

import {
  extractPositionals,
  hasOptionBeforeDoubleDash,
  HELP_FLAGS,
  type CommandClassifier,
  type ShellCommandClass,
} from "./shell-command-class.js"

const JOURNALCTL_WRITE_FLAGS = new Set([
  "--vacuum-size", "--vacuum-time", "--vacuum-files", "--rotate", "--flush", "--sync",
  "--relinquish-var", "--smart-relinquish-var", "--setup-keys", "--update-catalog",
])
const SYSTEMCTL_READ_SUBCOMMANDS = new Set([
  "status", "show", "cat", "help", "list-units", "list-unit-files", "list-timers", "list-sockets",
  "list-dependencies", "list-jobs", "list-machines", "is-active", "is-enabled", "is-failed",
  "is-system-running", "show-environment", "get-default",
])
const SYSTEMCTL_WRITE_SUBCOMMANDS = new Set([
  "start", "stop", "restart", "reload", "reload-or-restart", "try-restart", "try-reload-or-restart",
  "kill", "clean", "freeze", "thaw", "set-property", "enable", "disable", "reenable", "preset",
  "preset-all", "mask", "unmask", "link", "revert", "add-wants", "add-requires", "edit",
  "set-default", "daemon-reload", "daemon-reexec", "reset-failed", "set-environment",
  "unset-environment", "import-environment", "isolate", "default", "rescue", "emergency",
  "halt", "poweroff", "reboot", "kexec", "suspend", "hibernate", "hybrid-sleep", "suspend-then-hibernate",
])
const SYSTEMCTL_VALUE_FLAGS = new Set([
  "-n", "--lines", "-p", "--property", "-t", "--type", "--state", "-o", "--output", "-H", "--host",
  "-M", "--machine",
])

function classifySystemctl(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, SYSTEMCTL_VALUE_FLAGS, 1)
  if (sub === undefined || SYSTEMCTL_READ_SUBCOMMANDS.has(sub)) return "read"
  return SYSTEMCTL_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

function classifyJournalctl(args: string[]): ShellCommandClass {
  return args.some((arg) => JOURNALCTL_WRITE_FLAGS.has(arg.split("=")[0])) ? "write" : "read"
}

const TIMEDATECTL_READ_SUBCOMMANDS = new Set(["status", "show", "timesync-status", "show-timesync", "list-timezones"])
function classifyTimedatectl(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, new Set(["-H", "--host", "-M", "--machine", "-p", "--property"]), 1)
  if (sub === undefined || TIMEDATECTL_READ_SUBCOMMANDS.has(sub)) return "read"
  return sub.startsWith("set-") ? "write" : "uncertain"
}

const HOSTNAMECTL_READ_SUBCOMMANDS = new Set(["status", "hostname"])
function classifyHostnamectl(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, new Set(["-H", "--host", "-M", "--machine"]), 1)
  if (sub === undefined || HOSTNAMECTL_READ_SUBCOMMANDS.has(sub)) return "read"
  return sub.startsWith("set-") ? "write" : "uncertain"
}

const LOGINCTL_READ_SUBCOMMANDS = new Set([
  "list-sessions", "session-status", "show-session", "list-users", "user-status", "show-user",
  "list-seats", "seat-status", "show-seat",
])
const LOGINCTL_WRITE_SUBCOMMANDS = new Set([
  "activate", "lock-session", "unlock-session", "lock-sessions", "unlock-sessions",
  "terminate-session", "kill-session", "enable-linger", "disable-linger", "terminate-user",
  "kill-user", "attach", "flush-devices", "terminate-seat",
])
function classifyLoginctl(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, SYSTEMCTL_VALUE_FLAGS, 1)
  if (sub === undefined || LOGINCTL_READ_SUBCOMMANDS.has(sub)) return "read"
  return LOGINCTL_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const FIND_WRITE_FLAGS = new Set(["-delete", "-fls", "-fprint", "-fprint0", "-fprintf"])
const FIND_EXEC_FLAGS = new Set(["-exec", "-execdir", "-ok", "-okdir"])
function classifyFind(args: string[]): ShellCommandClass {
  let sawExec = false
  for (const arg of args) {
    if (FIND_WRITE_FLAGS.has(arg)) return "write"
    if (FIND_EXEC_FLAGS.has(arg)) sawExec = true
  }
  return sawExec ? "uncertain" : "read"
}

function classifySort(args: string[]): ShellCommandClass {
  return args.some((arg) => arg === "--output" || arg.startsWith("--output=") || /^-[^-]*o/.test(arg)) ? "write" : "read"
}

function classifyDate(args: string[]): ShellCommandClass {
  return args.some((arg) => arg === "-s" || arg === "--set" || arg.startsWith("--set=")) ? "write" : "read"
}

const IP_WRITE_VERBS = new Set(["add", "append", "change", "del", "delete", "flush", "replace", "set"])
function classifyIp(args: string[]): ShellCommandClass {
  return args.some((arg) => IP_WRITE_VERBS.has(arg)) ? "write" : "read"
}

function classifyYq(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  for (const arg of args) {
    if (arg === "--") break
    if (arg === "-i" || arg === "--inplace" || arg === "--in-place") return "write"
    if (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("i")) return "write"
  }
  return "read"
}

const SSH_KEYGEN_READ_MODES = new Set(["l", "y", "F"])
const SSH_KEYGEN_READ_FLAGS = new Set(["l", "y", "F", "f", "E", "v", "B", "m"])
const SSH_KEYGEN_VALUE_FLAGS = new Set(["f", "E", "F", "m"])
function classifySshKeygen(args: string[]): ShellCommandClass {
  let hasReadMode = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "--") break
    if (!arg.startsWith("-") || arg === "-") continue
    if (arg.startsWith("--")) return "write"
    const chars = arg.slice(1)
    if (chars.length === 0) return "write"
    for (let c = 0; c < chars.length; c += 1) {
      const flag = chars[c]
      if (!SSH_KEYGEN_READ_FLAGS.has(flag)) return "write"
      if (SSH_KEYGEN_READ_MODES.has(flag)) hasReadMode = true
      if (SSH_KEYGEN_VALUE_FLAGS.has(flag)) {
        if (c === chars.length - 1) i += 1
        break
      }
    }
  }
  return hasReadMode ? "read" : "write"
}

const OPENSSL_READ_SUBCOMMANDS = new Set([
  "x509", "dgst", "md5", "sha1", "sha256", "sha512", "verify", "version", "list", "ciphers",
  "asn1parse", "s_client",
])
const OPENSSL_WRITE_SUBCOMMANDS = new Set([
  "genrsa", "genpkey", "gendsa", "ecparam", "dhparam", "dsaparam", "req", "ca", "pkcs12",
  "enc", "cms", "smime", "rehash",
])
const OPENSSL_WRITE_FLAGS = new Set(["-out", "-keyout", "-sign", "-signkey", "-CA", "-CAkey", "-CAcreateserial", "-CAserial"])

function classifyOpenssl(args: string[]): ShellCommandClass {
  const sub = args[0]
  if (sub === undefined) return "uncertain"
  if (HELP_FLAGS.has(sub)) return "read"
  if (OPENSSL_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (!OPENSSL_READ_SUBCOMMANDS.has(sub)) return "uncertain"
  const writes = args.slice(1).some(
    (arg) => OPENSSL_WRITE_FLAGS.has(arg) || arg.startsWith("-out=") || arg.startsWith("-keyout=") || arg.startsWith("-signkey="),
  )
  return writes ? "write" : "read"
}

const TAR_EXEC_FLAGS = new Set(["--to-command", "--checkpoint-action", "--use-compress-program", "-I"])
const TAR_EXEC_PREFIXES = ["--to-command=", "--checkpoint-action=", "--use-compress-program="]
const TAR_WRITE_LONG_FLAGS = new Set([
  "--extract", "--get", "--create", "--append", "--update", "--delete", "--concatenate", "--catenate",
])

function classifyTar(args: string[]): ShellCommandClass {
  if (args.length === 0) return "uncertain"
  if (args.length === 1 && HELP_FLAGS.has(args[0])) return "read"
  if (hasOptionBeforeDoubleDash(args, TAR_EXEC_FLAGS, TAR_EXEC_PREFIXES)) return "uncertain"
  let isList = false
  let isWrite = false
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "--") break
    if (arg === "--list") {
      isList = true
      continue
    }
    if (TAR_WRITE_LONG_FLAGS.has(arg)) {
      isWrite = true
      continue
    }
    if (arg.startsWith("--")) continue
    const chars = arg.startsWith("-") ? arg.slice(1) : i === 0 && /^[A-Za-z]+$/.test(arg) ? arg : ""
    if (!chars) continue
    for (let c = 0; c < chars.length; c += 1) {
      const ch = chars[c]
      if (ch === "t") isList = true
      else if ("xcruA".includes(ch)) isWrite = true
      else if (ch === "I") return "uncertain"
      if (ch === "f" || ch === "C" || ch === "T" || ch === "X") {
        if (c === chars.length - 1) i += 1
        break
      }
    }
  }
  return isWrite ? "write" : isList ? "read" : "uncertain"
}

function classifyUnzip(args: string[]): ShellCommandClass {
  if (args.length === 0) return "uncertain"
  if (args.length === 1 && (HELP_FLAGS.has(args[0]) || args[0] === "-v")) return "read"
  let isReadMode = false
  for (const arg of args) {
    if (arg === "--") break
    if (arg === "-d" || arg.startsWith("-d")) return "write"
    if (arg.startsWith("-") && !arg.startsWith("--")) {
      const chars = arg.slice(1)
      if (chars.includes("l") || chars.includes("t") || chars.includes("Z")) isReadMode = true
    }
  }
  return isReadMode ? "read" : "write"
}

export const SYSTEM_CLI_CLASSIFIERS: Readonly<Record<string, CommandClassifier>> = {
  systemctl: classifySystemctl,
  journalctl: classifyJournalctl,
  timedatectl: classifyTimedatectl,
  hostnamectl: classifyHostnamectl,
  loginctl: classifyLoginctl,
  find: classifyFind,
  sort: classifySort,
  date: classifyDate,
  ip: classifyIp,
  yq: classifyYq,
  "ssh-keygen": classifySshKeygen,
  openssl: classifyOpenssl,
  tar: classifyTar,
  unzip: classifyUnzip,
}
