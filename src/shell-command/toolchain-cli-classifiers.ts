/**
 * Three-class classifiers for network, package-manager, and developer toolchain CLIs
 * (`curl`, `dpkg`, `apt`, `apt-get`, `brew`, `npm`/`pnpm`/`yarn`, `pip`, `uv`, `cargo`, `go`, `tsc`, `npx`).
 */

import {
  extractPositionals,
  HELP_FLAGS,
  type CommandClassifier,
  type ShellCommandClass,
} from "./shell-command-class.js"

const VERSION_OR_HELP_FLAGS = new Set(["--version", "-v", "-V", "--help", "-h"])

const CURL_OUTPUT_FLAGS = new Set([
  "--output", "--output-dir", "--dump-header", "--cookie-jar", "--trace", "--trace-ascii",
  "--etag-save", "--stderr", "--hsts", "--alt-svc", "--libcurl",
])
const CURL_DATA_FLAGS = new Set([
  "--data", "--data-ascii", "--data-binary", "--data-raw", "--data-urlencode", "--json",
  "--form", "--form-string", "--upload-file",
])
const CURL_VALUE_SHORT_CHARS = "mHAXdubewrxTFEUCYyzPQt"
const CURL_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

function classifyCurl(args: string[]): ShellCommandClass {
  if (args.length === 1 && (HELP_FLAGS.has(args[0]) || args[0] === "-V")) return "read"
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === "--") break
    if (arg === "--config" || arg.startsWith("--config=")) return "uncertain"
    if (arg === "--remote-name" || arg === "--remote-name-all") return "write"
    if (CURL_DATA_FLAGS.has(arg) || [...CURL_DATA_FLAGS].some((flag) => arg.startsWith(`${flag}=`))) return "write"
    if (CURL_OUTPUT_FLAGS.has(arg)) {
      const target = args[i + 1]
      i += 1
      if (target !== "/dev/null") return "write"
      continue
    }
    if (arg.startsWith("--") && arg.includes("=")) {
      const eq = arg.indexOf("=")
      const flag = arg.slice(0, eq)
      const val = arg.slice(eq + 1)
      if (CURL_OUTPUT_FLAGS.has(flag) && val !== "/dev/null") return "write"
      if (flag === "--request" && !CURL_READ_METHODS.has(val.toUpperCase())) return "write"
      continue
    }
    if (arg === "--request") {
      const method = args[i + 1]
      i += 1
      if (!method || !CURL_READ_METHODS.has(method.toUpperCase())) return "write"
      continue
    }
    if (!arg.startsWith("-") || arg.startsWith("--")) continue
    for (let at = 1; at < arg.length; at += 1) {
      const ch = arg[at]
      if (ch === "K") return "uncertain"
      if (ch === "O" || "dFT".includes(ch)) return "write"
      if ("oDc".includes(ch)) {
        const value = arg.slice(at + 1) || args[++i]
        if (value !== "/dev/null") return "write"
        break
      }
      if (ch === "X") {
        const value = arg.slice(at + 1) || args[++i]
        if (!value || !CURL_READ_METHODS.has(value.toUpperCase())) return "write"
        break
      }
      if (CURL_VALUE_SHORT_CHARS.includes(ch)) {
        if (at === arg.length - 1) i += 1
        break
      }
    }
  }
  return "uncertain"
}

const DPKG_WRITE_FLAGS = new Set([
  "-i", "--install", "-r", "--remove", "-P", "--purge", "-A", "--auto-remove", "--unpack",
  "--configure", "--triggers-only", "--set-selections", "--clear-selections",
])
const DPKG_READ_FLAGS = new Set([
  "-l", "--list", "-L", "--listfiles", "-S", "--search", "-s", "--status", "-p", "--print-avail",
  "--print-architecture", "--print-foreign-architectures", "--compare-versions", "-W", "--show",
  "-c", "--contents", "-I", "--info", "--get-selections", "--audit",
])

function classifyDpkg(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  if (args.some((arg) => DPKG_WRITE_FLAGS.has(arg))) return "write"
  return args.some((arg) => DPKG_READ_FLAGS.has(arg)) ? "read" : "uncertain"
}

const APT_READ_SUBCOMMANDS = new Set(["list", "search", "show", "policy", "depends", "rdepends", "help"])
const APT_WRITE_SUBCOMMANDS = new Set([
  "install", "reinstall", "remove", "purge", "upgrade", "full-upgrade", "dist-upgrade",
  "autoremove", "update", "edit-sources", "satisfy", "autopurge",
])
function classifyApt(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, new Set(["-o", "-c", "-t", "--target-release"]), 1)
  if (sub === undefined) return "uncertain"
  if (APT_READ_SUBCOMMANDS.has(sub)) return "read"
  return APT_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const APT_GET_WRITE_SUBCOMMANDS = new Set([
  "install", "reinstall", "remove", "purge", "upgrade", "dist-upgrade", "dselect-upgrade",
  "autoremove", "autopurge", "update", "clean", "autoclean", "source", "build-dep", "download", "satisfy",
])
function classifyAptGet(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub] = extractPositionals(args, new Set(["-o", "-c", "-t", "--target-release"]), 1)
  if (sub === undefined) return "uncertain"
  if (sub === "check") return "read"
  return APT_GET_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const BREW_READ_SUBCOMMANDS = new Set([
  "list", "ls", "info", "abv", "search", "deps", "uses", "leaves", "outdated", "doctor", "dr",
  "config", "desc", "cat", "help", "--prefix", "--cellar", "--repository", "--repo", "--cache",
  "--version", "-v",
])
const BREW_WRITE_SUBCOMMANDS = new Set([
  "install", "reinstall", "uninstall", "remove", "rm", "upgrade", "update", "tap", "untap",
  "cleanup", "link", "ln", "unlink", "pin", "unpin", "autoremove", "postinstall", "migrate",
])
function classifyBrew(args: string[]): ShellCommandClass {
  if (args.length === 0) return "uncertain"
  if (args.some((arg) => HELP_FLAGS.has(arg)) || BREW_READ_SUBCOMMANDS.has(args[0])) return "read"
  const [sub, verb] = extractPositionals(args, new Set(), 2)
  if (sub === undefined) return "uncertain"
  if (sub === "services") return verb === "list" || verb === "info" ? "read" : verb === undefined ? "uncertain" : "write"
  if (BREW_READ_SUBCOMMANDS.has(sub)) return "read"
  return BREW_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const JS_PKG_WRITE_SUBCOMMANDS = new Set([
  "install", "i", "ci", "add", "remove", "rm", "uninstall", "un", "update", "up", "upgrade",
  "init", "create", "publish", "unpublish", "link", "unlink", "prune", "dedupe", "rebuild",
  "pack", "version", "dist-tag", "deprecate", "login", "logout", "adduser", "token", "dlx",
])
function classifyJsPackageManager(args: string[]): ShellCommandClass {
  const [sub, verb] = extractPositionals(args, new Set(["--prefix", "-C", "--dir", "--workspace", "-w"]), 2)
  if (sub === undefined) return "uncertain"
  if (JS_PKG_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "config" && (verb === "set" || verb === "delete")) return "write"
  if (sub === "cache" && verb === "clean") return "write"
  if (sub === "audit" && verb === "fix") return "write"
  return "uncertain"
}

const PIP_READ_SUBCOMMANDS = new Set(["list", "show", "freeze", "check", "inspect", "debug", "help"])
const PIP_WRITE_SUBCOMMANDS = new Set(["install", "uninstall", "download", "wheel"])
function classifyPip(args: string[]): ShellCommandClass {
  if (args.length === 1 && (HELP_FLAGS.has(args[0]) || args[0] === "-V")) return "read"
  const [sub, verb] = extractPositionals(args, new Set(["--python", "--proxy", "--cert", "--cache-dir"]), 2)
  if (sub === undefined) return "uncertain"
  if (PIP_READ_SUBCOMMANDS.has(sub)) return "read"
  if (PIP_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "cache") return verb === "dir" || verb === "info" || verb === "list" ? "read" : verb === "remove" || verb === "purge" ? "write" : "uncertain"
  if (sub === "config") return verb === "list" || verb === "get" || verb === "debug" ? "read" : verb === "set" || verb === "unset" || verb === "edit" ? "write" : "uncertain"
  return "uncertain"
}

const UV_READ_SUBCOMMANDS = new Set(["version", "help"])
const UV_WRITE_SUBCOMMANDS = new Set(["add", "remove", "sync", "lock", "init", "build", "publish", "venv", "export"])
const UV_GROUP_READ: Readonly<Record<string, ReadonlySet<string>>> = {
  pip: new Set(["list", "show", "freeze", "check"]),
  python: new Set(["list", "find", "dir"]),
  tool: new Set(["list", "dir"]),
  cache: new Set(["dir"]),
}
const UV_GROUP_WRITE: Readonly<Record<string, ReadonlySet<string>>> = {
  pip: new Set(["install", "uninstall", "sync", "compile"]),
  python: new Set(["install", "uninstall", "pin", "upgrade"]),
  tool: new Set(["install", "uninstall", "upgrade", "update-shell"]),
  cache: new Set(["clean", "prune"]),
  self: new Set(["update"]),
}
function classifyUv(args: string[]): ShellCommandClass {
  if (args.length === 1 && (HELP_FLAGS.has(args[0]) || args[0] === "-V")) return "read"
  const [sub, verb] = extractPositionals(args, new Set(["--directory", "--project", "--cache-dir", "--config-file"]), 2)
  if (sub === undefined) return "uncertain"
  if (UV_READ_SUBCOMMANDS.has(sub) || UV_GROUP_READ[sub]?.has(verb ?? "")) return "read"
  if (UV_WRITE_SUBCOMMANDS.has(sub) || UV_GROUP_WRITE[sub]?.has(verb ?? "")) return "write"
  return "uncertain"
}

const CARGO_READ_SUBCOMMANDS = new Set(["version", "help"])
const CARGO_WRITE_SUBCOMMANDS = new Set([
  "build", "b", "install", "uninstall", "add", "remove", "rm", "clean", "publish", "init", "new",
  "fix", "fmt", "update", "fetch", "vendor", "package", "login", "logout", "yank", "owner",
])
function classifyCargo(args: string[]): ShellCommandClass {
  if (args.length === 1 && (HELP_FLAGS.has(args[0]) || args[0] === "-V")) return "read"
  const [sub] = extractPositionals(args, new Set(["-C", "--manifest-path", "--config", "--color"]), 1)
  if (sub === undefined) return "uncertain"
  if (CARGO_READ_SUBCOMMANDS.has(sub)) return "read"
  return CARGO_WRITE_SUBCOMMANDS.has(sub) ? "write" : "uncertain"
}

const GO_READ_SUBCOMMANDS = new Set(["version", "help", "doc"])
const GO_WRITE_SUBCOMMANDS = new Set(["build", "install", "get", "generate", "clean", "fmt", "fix"])
function classifyGo(args: string[]): ShellCommandClass {
  if (args.length === 1 && HELP_FLAGS.has(args[0])) return "read"
  const [sub, verb] = extractPositionals(args, new Set(["-C"]), 2)
  if (sub === undefined) return "uncertain"
  if (GO_READ_SUBCOMMANDS.has(sub)) return "read"
  if (sub === "env") return args.some((arg) => arg === "-w" || arg === "-u") ? "write" : "read"
  if (GO_WRITE_SUBCOMMANDS.has(sub)) return "write"
  if (sub === "mod") return verb === "graph" || verb === "why" || verb === "verify" ? "read" : verb !== undefined ? "write" : "uncertain"
  return "uncertain"
}

const NPX_VERSION_PROBE_TOOLS = new Set([
  "tsc", "mocha", "karma", "jest", "vitest", "eslint", "prettier", "biome", "oxlint",
  "babel", "rollup", "webpack", "vite", "esbuild", "tsx", "ts-node", "playwright",
])
function classifyTsc(args: string[]): ShellCommandClass {
  return args.length === 1 && VERSION_OR_HELP_FLAGS.has(args[0]) ? "read" : "write"
}
function classifyNpx(args: string[]): ShellCommandClass {
  if (args.length === 1 && VERSION_OR_HELP_FLAGS.has(args[0])) return "read"
  let idx = 0
  if (args[idx] === "--no-install" || args[idx] === "--no") idx += 1
  if (args.length - idx === 2 && NPX_VERSION_PROBE_TOOLS.has(args[idx]) && VERSION_OR_HELP_FLAGS.has(args[idx + 1])) {
    return "read"
  }
  return "uncertain"
}

export const TOOLCHAIN_CLI_CLASSIFIERS: Readonly<Record<string, CommandClassifier>> = {
  curl: classifyCurl,
  dpkg: classifyDpkg,
  apt: classifyApt,
  "apt-get": classifyAptGet,
  brew: classifyBrew,
  npm: classifyJsPackageManager,
  pnpm: classifyJsPackageManager,
  yarn: classifyJsPackageManager,
  pip: classifyPip,
  pip3: classifyPip,
  uv: classifyUv,
  cargo: classifyCargo,
  go: classifyGo,
  tsc: classifyTsc,
  npx: classifyNpx,
}
