/**
 * The tables that classify shell commands into `"read"`, `"write"`, and `"uncertain"`.
 *
 * Strictly proven read-only commands and subcommands classify as `"read"`. Known mutating
 * commands and subcommands classify as `"write"`. Opaque interpreters, shells, remote executors,
 * and unlisted commands classify as `"uncertain"` (never silently assumed `"read"`).
 */

import { CMONIQ_CLI_CLASSIFIERS } from "./cmoniq-cli-classifiers.js"
import { DEVOPS_CLI_CLASSIFIERS } from "./devops-cli-classifiers.js"
import { HELP_FLAGS, type CommandClassifier, type ShellCommandClass } from "./shell-command-class.js"
import { SYSTEM_CLI_CLASSIFIERS } from "./system-cli-classifiers.js"
import { TOOLCHAIN_CLI_CLASSIFIERS } from "./toolchain-cli-classifiers.js"

export { HELP_FLAGS, type CommandClassifier }

/** Per-command 3-class classifiers for structured CLIs with both read-only and mutating forms. */
export const COMMAND_CLASSIFIERS: Readonly<Record<string, CommandClassifier>> = {
  ...CMONIQ_CLI_CLASSIFIERS,
  ...DEVOPS_CLI_CLASSIFIERS,
  ...SYSTEM_CLI_CLASSIFIERS,
  ...TOOLCHAIN_CLI_CLASSIFIERS,
}

export const READ_ONLY_COMMANDS = new Set([
  // Core filesystem, text, and path inspection
  "cd", "ls", "dir", "vdir", "cat", "head", "tail", "grep", "rg", "egrep", "fgrep", "fd", "ag", "ack",
  "bat", "batcat", "wc", "stat", "file", "du", "df", "tree", "pwd", "which", "whereis", "echo", "printf",
  "whoami", "id", "basename", "dirname", "realpath", "readlink", "pathchk", "jq", "uniq", "cut", "tr",
  "diff", "diffstat", "colordiff", "cmp", "paste", "seq", "comm", "nl", "tac", "rev", "fold", "fmt",
  "column", "expand", "unexpand", "join", "printenv", "type",
  // Checksums, encoding, and binary/compressed text inspection
  "md5sum", "sha1sum", "sha256sum", "sha512sum", "shasum", "b2sum", "sum", "cksum", "base64",
  "readelf", "nm", "strings", "size", "hexdump", "od",
  "zcat", "bzcat", "xzcat", "lzcat", "zgrep", "bzgrep", "xzgrep", "zipinfo",
  // Process, hardware, mount, user, and network read-only probes
  "ps", "pstree", "pgrep", "pidof", "lsof", "uptime", "free", "nproc", "vmstat",
  "uname", "arch", "hostname", "tty", "locale", "cal",
  "lsblk", "lscpu", "lsusb", "lspci", "lsmod", "lsattr", "getfacl", "findmnt", "mountpoint",
  "w", "who", "users", "last", "groups", "logname",
  "ss", "ping", "dig", "host", "nslookup", "getent", "whois", "traceroute", "tracepath",
  "dpkg-query", "apt-cache",
  // Shell grammar & pure builtins: a test, a no-op and the way out of a loop change nothing, `read` only a variable.
  "true", "false", "[[", "[", "test", ":", "break", "continue", "read",
])

/** PowerShell cmdlets that only change shell directory state (matched case-insensitively). */
export const CASE_INSENSITIVE_READ_ONLY_COMMANDS = new Set(["set-location"])

export const READ_ONLY_REQCOON = new Set(["search", "show", "ontology", "list", "report", "help", "version"])

export const REQCOON_WRITE_VERBS = new Set([
  "sync", "attest", "review", "init", "add", "update", "remove", "set", "migrate", "fix",
])

export const READ_ONLY_GIT = new Set([
  "status", "log", "show", "ls-files", "ls-tree", "ls-remote", "blame", "rev-parse", "describe",
  "shortlog", "cat-file", "grep", "whatchanged", "merge-base", "rev-list", "for-each-ref",
  "show-ref", "diff-tree", "diff-files", "diff-index", "name-rev", "check-ignore", "check-attr",
  "check-ref-format", "var", "count-objects", "cherry", "range-diff", "fsck",
  "verify-commit", "verify-tag", "verify-pack", "version", "help",
])

/** Git subcommands that are known to mutate working tree, index, refs, or repository state. */
export const GIT_WRITE_SUBCOMMANDS = new Set([
  "add", "am", "bisect", "checkout", "cherry-pick", "clean", "clone", "commit", "commit-tree",
  "fetch", "gc", "init", "merge", "mv", "notes", "prune", "pull", "push", "rebase", "repack",
  "replace", "reset", "restore", "revert", "rm", "submodule", "switch", "update-index",
  "update-ref", "write-tree",
])

/**
 * Commands that are known to mutate files, processes, or system state unconditionally.
 *
 * They stay `"write"` even when they carry a help flag: the flag tells a command that it is
 * asked to act, not that it may act.
 */
export const KNOWN_WRITE_COMMANDS = new Set([
  "rm", "rmdir", "unlink", "cp", "mv", "install", "mkdir", "touch", "tee", "chmod", "chown", "chgrp",
  "dd", "truncate", "shred", "ln", "mktemp", "patch", "chattr", "setfacl",
  "service", "scp", "rsync", "sftp", "wget",
  "kill", "pkill", "killall",
  "zip", "gzip", "gunzip", "bzip2", "bunzip2", "xz", "unxz", "zstd", "unzstd",
])

/**
 * Opaque interpreters, shells, remote executors, and task runners whose side effects cannot be
 * proven statically. Always classified as `"uncertain"` (and treated as writes by boolean callers),
 * even when carrying a help/version flag like `python3 script.py --help` or `node --version`.
 */
export const OPAQUE_COMMANDS = new Set([
  "python", "python3", "node", "nodejs", "bun", "deno", "ruby", "perl", "php", "lua", "Rscript",
  "julia", "tclsh", "expect",
  "bash", "sh", "zsh", "dash", "fish", "ksh", "csh", "tcsh",
  "pwsh", "powershell", "powershell.exe", "cmd", "cmd.exe",
  "eval", "exec", "source", ".", "xargs", "ssh", "sudo", "su", "doas", "runuser",
  "make", "cmake", "pytest", "mvn", "gradle", "just", "ant", "ninja", "bazel",
])

/** The commands that run the command that follows them instead of doing a thing of their own. */
export const WRAPPER_COMMANDS = new Set(["timeout", "time", "nice", "env", "command", "nohup", "stdbuf"])

/** The shells whose words can hold a script of their own, as in `bash -c "<script>"`. */
export const SCRIPT_SHELLS = new Set(["bash", "sh", "zsh", "dash", "pwsh", "powershell", "powershell.exe", "cmd", "cmd.exe"])

/** The flags of the wrappers that carry a value of their own. */
export const WRAPPER_VALUE_FLAGS: Record<string, Set<string>> = {
  timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
  nice: new Set(["-n", "--adjustment"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
}

/** The verbs of the rattorney CLI that only read. */
export const RATTORNEY_READ_VERBS: Record<string, Set<string>> = {
  task: new Set(["show", "list", "ready", "history"]),
  request: new Set(["status", "session", "thread", "open"]),
  incident: new Set(["list", "show"]),
  memory: new Set(["list", "show", "search"]),
  commit: new Set(["show"]),
  config: new Set(["show"]),
  charter: new Set(["show", "render", "audit"]),
  store: new Set(["health"]),
}

/** Known mutating groups and verbs of the rattorney CLI. */
export const RATTORNEY_WRITE_GROUPS = new Set(["land", "hook", "primary"])
export const RATTORNEY_WRITE_VERBS: Record<string, Set<string>> = {
  task: new Set([
    "create", "claim", "renew", "release", "update", "snooze", "focus-step", "plan", "verify",
    "rename-check", "note", "close", "maintenance", "supersede-attempt", "delivery",
    "confirm-delivery", "record-merge",
  ]),
  request: new Set(["reading", "question", "clarify", "validate", "close"]),
  incident: new Set(["open", "report", "update", "close"]),
  memory: new Set(["add", "update", "delete", "remove"]),
  commit: new Set(["approve", "revoke"]),
  config: new Set(["set", "unset", "init"]),
  worktree: new Set(["create", "remove", "prune", "clean"]),
}

/** The flags of git that stand before its sub-command. */
export const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set([
  "-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env",
])

/**
 * The settings of git that name a program.
 *
 * git runs the program such a setting names: the hook of the file-system monitor, the editor
 * of a commit message, the pager of the output, the filter of a file, the helper of a
 * credential. The check cannot see into such a program, so a command that carries the setting
 * cannot be a read - unless the program is one the check knows to read.
 */
const GIT_PROGRAM_SETTINGS = new Set([
  "core.fsmonitor", "core.editor", "core.pager", "core.askpass", "core.gitProxy", "core.sshCommand",
  "sequence.editor", "gpg.program", "diff.external", "merge.tool", "credential.helper",
  "uploadpack.packObjectsHook",
])

/** The settings of git that name a program by their shape: the filter of a file, the tool of a diff. */
const GIT_PROGRAM_SETTING_SHAPES: readonly RegExp[] = [
  /^gpg\..+\.program$/,
  /^pager\..+$/,
  /^filter\..+\.(?:process|clean|smudge)$/,
  /^difftool\..+\.cmd$/,
  /^mergetool\..+\.cmd$/,
  /^diff\..+\.command$/,
  /^merge\..+\.driver$/,
]

/** Whether a setting of git names a program that git runs. */
export function gitSettingNamesProgram(setting: string): boolean {
  const key = setting.split("=", 1)[0]
  return GIT_PROGRAM_SETTINGS.has(key) || GIT_PROGRAM_SETTING_SHAPES.some((shape) => shape.test(key))
}

/** An assignment at the head of a command, such as `LANG=C`. */
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

export const GIT_CLASS_FORMS: Readonly<Record<string, (args: string[]) => ShellCommandClass>> = {
  stash: (args) => (["list", "show"].includes(args[0] ?? "") ? "read" : "write"),
  tag: (args) =>
    !args.some((arg) => arg === "-l" || arg === "--list") && args.some((arg) => !arg.startsWith("-"))
      ? "write"
      : "read",
  branch: (args) => {
    // Listing filters consume a revision. A bare revision without a filter creates a branch.
    if (
      args.some((arg) =>
        /^-(?:[dDmMcCf]|[ar]+[dDmMcCf])|^--(?:delete|move|copy|force|edit-description|set-upstream|unset-upstream)/.test(
          arg,
        ),
      )
    ) {
      return "write"
    }
    if (args.some((arg) => ["-l", "--list", "-a", "--all", "-r", "--remotes"].includes(arg))) return "read"
    return args.some(
      (arg, index) =>
        !arg.startsWith("-") &&
        !["--merged", "--no-merged", "--contains", "--no-contains", "--points-at"].includes(args[index - 1] ?? ""),
    )
      ? "write"
      : "read"
  },
  remote: (args) =>
    ["add", "append", "rename", "remove", "rm", "set-head", "set-branches", "set-url", "prune", "update"].includes(
      args[0] ?? "",
    )
      ? "write"
      : "read",
  config: (args) =>
    args.some((arg) => ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(arg)) ? "read" : "write",
  reflog: (args) => (args.some((arg) => ["expire", "delete"].includes(arg)) ? "write" : "read"),
  diff: (args) => (args.some((arg) => arg === "--output" || arg.startsWith("--output=")) ? "write" : "read"),
  // `git apply` with `--stat`, `--numstat`, `--summary`, or `--check` only inspects unless `--apply` is also given.
  apply: (args) => {
    const hasReadOnlyFlag = args.some((arg) => ["--stat", "--numstat", "--summary", "--check"].includes(arg))
    const forcesApply = args.some((arg) => arg === "--apply")
    return !hasReadOnlyFlag || forcesApply ? "write" : "read"
  },
  worktree: (args) => (args[0] === "list" ? "read" : "write"),
}
