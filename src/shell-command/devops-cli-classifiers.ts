/**
 * Three-class classifiers for DevOps & platform CLIs (`docker`, `podman`, `kubectl`, `helm`, `gh`).
 */

import {
  extractPositionals,
  hasOptionBeforeDoubleDash,
  HELP_FLAGS,
  type CommandClassifier,
  type ShellCommandClass,
} from "./shell-command-class.js"

const DOCKER_GLOBAL_VALUE_FLAGS = new Set([
  "-H", "--host", "--context", "-c", "--config", "-l", "--log-level", "--tlscacert", "--tlscert",
  "--tlskey", "--url", "--connection", "--identity", "--root", "--runroot", "--storage-driver",
])
const DOCKER_READ_SUBCOMMANDS = new Set([
  "ps", "images", "logs", "inspect", "stats", "top", "port", "diff", "history", "events",
  "info", "version", "search", "help",
])
const DOCKER_WRITE_SUBCOMMANDS = new Set([
  "run", "exec", "start", "stop", "restart", "kill", "rm", "rmi", "build", "pull", "push",
  "commit", "cp", "create", "pause", "unpause", "rename", "update", "tag", "load", "save",
  "import", "export", "login", "logout", "prune", "attach", "wait", "checkpoint", "deploy",
])
const DOCKER_GROUP_READ_VERBS = new Map<string, ReadonlySet<string>>([
  ["container", new Set(["ls", "list", "ps", "inspect", "logs", "top", "stats", "port", "diff"])],
  ["image", new Set(["ls", "list", "inspect", "history"])],
  ["volume", new Set(["ls", "list", "inspect"])],
  ["network", new Set(["ls", "list", "inspect"])],
  ["system", new Set(["df", "info", "events"])],
  ["context", new Set(["ls", "list", "inspect", "show"])],
  ["builder", new Set(["ls", "inspect", "du", "version"])],
  ["buildx", new Set(["ls", "inspect", "du", "version"])],
  ["manifest", new Set(["inspect"])],
  ["node", new Set(["ls", "list", "ps", "inspect"])],
  ["service", new Set(["ls", "list", "ps", "inspect", "logs"])],
  ["stack", new Set(["ls", "list", "ps", "services"])],
  ["secret", new Set(["ls", "list", "inspect"])],
  ["config", new Set(["ls", "list", "inspect"])],
  ["plugin", new Set(["ls", "list", "inspect"])],
  ["pod", new Set(["ls", "list", "ps", "inspect", "stats", "top"])],
])
const DOCKER_GROUP_WRITE_VERBS = new Set([
  "rm", "remove", "prune", "create", "start", "stop", "restart", "kill", "run", "exec", "build",
  "push", "pull", "connect", "disconnect", "update", "rename", "pause", "unpause", "commit",
  "cp", "tag", "save", "load", "import", "export", "use", "enable", "disable", "install",
  "upgrade", "set", "scale", "rollback", "deploy", "up", "down", "init", "annotate",
])
const DOCKER_COMPOSE_VALUE_FLAGS = new Set([
  "-f", "--file", "-p", "--project-name", "--project-directory", "--env-file", "--profile",
])
const DOCKER_COMPOSE_READ_VERBS = new Set(["ps", "ls", "logs", "images", "config", "top", "port", "version", "events"])

function classifyDocker(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg)) || (args.length === 1 && args[0] === "-v")) return "read"
  let subIndex = -1
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (DOCKER_GLOBAL_VALUE_FLAGS.has(arg)) {
      i += 1
      continue
    }
    if (arg.startsWith("-")) continue
    subIndex = i
    break
  }
  if (subIndex < 0) return "uncertain"
  const sub = args[subIndex]
  const rest = args.slice(subIndex + 1)

  if (sub === "compose") {
    const [verb] = extractPositionals(rest, DOCKER_COMPOSE_VALUE_FLAGS, 1)
    if (verb === undefined) return "uncertain"
    if (verb === "config") {
      return hasOptionBeforeDoubleDash(rest, new Set(["-o", "--output"]), ["--output="]) ? "write" : "read"
    }
    if (DOCKER_COMPOSE_READ_VERBS.has(verb)) return "read"
    return DOCKER_GROUP_WRITE_VERBS.has(verb) ? "write" : "uncertain"
  }
  if (DOCKER_READ_SUBCOMMANDS.has(sub)) return "read"
  if (DOCKER_WRITE_SUBCOMMANDS.has(sub)) return "write"
  const groupReadVerbs = DOCKER_GROUP_READ_VERBS.get(sub)
  if (groupReadVerbs) {
    const [verb] = extractPositionals(rest, new Set(["--format", "-f", "--filter"]), 1)
    if (verb === undefined) return "uncertain"
    if (groupReadVerbs.has(verb)) return "read"
    return DOCKER_GROUP_WRITE_VERBS.has(verb) ? "write" : "uncertain"
  }
  return "uncertain"
}

const KUBECTL_VALUE_FLAGS = new Set([
  "-n", "--namespace", "--context", "--kubeconfig", "--cluster", "--user", "-o", "--output",
  "-l", "--selector", "--field-selector", "-f", "--filename", "--tail", "--since", "-c", "--container",
])
const KUBECTL_READ_VERBS = new Set([
  "get", "describe", "logs", "explain", "top", "api-resources", "api-versions", "cluster-info",
  "version", "diff", "events", "help",
])
const KUBECTL_WRITE_VERBS = new Set([
  "apply", "create", "delete", "edit", "patch", "replace", "scale", "rollout", "set", "label",
  "annotate", "cordon", "uncordon", "drain", "taint", "exec", "cp", "attach", "run", "expose",
  "autoscale", "port-forward", "debug", "proxy", "certificate",
])
const KUBECTL_CONFIG_READ_VERBS = new Set(["view", "get-contexts", "current-context", "get-clusters", "get-users"])

function classifyKubectl(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub, verb] = extractPositionals(args, KUBECTL_VALUE_FLAGS, 2)
  if (sub === undefined) return "uncertain"
  if (KUBECTL_READ_VERBS.has(sub)) return "read"
  if (KUBECTL_WRITE_VERBS.has(sub)) return "write"
  if (sub === "config") return verb === undefined ? "uncertain" : KUBECTL_CONFIG_READ_VERBS.has(verb) ? "read" : "write"
  if (sub === "auth") return verb === "can-i" || verb === "whoami" ? "read" : verb === "reconcile" ? "write" : "uncertain"
  return "uncertain"
}

const HELM_VALUE_FLAGS = new Set([
  "-n", "--namespace", "--kube-context", "--kubeconfig", "-o", "--output", "-f", "--values",
  "--set", "--repo", "--version", "--output-dir",
])
const HELM_READ_VERBS = new Set(["list", "ls", "status", "get", "history", "show", "search", "version", "env", "lint", "verify", "help"])
const HELM_WRITE_VERBS = new Set(["install", "upgrade", "uninstall", "delete", "rollback", "create", "package", "push", "pull", "dependency", "registry", "plugin"])

function classifyHelm(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const [sub, verb] = extractPositionals(args, HELM_VALUE_FLAGS, 2)
  if (sub === undefined) return "uncertain"
  if (sub === "template") return hasOptionBeforeDoubleDash(args, new Set(["--output-dir"]), ["--output-dir="]) ? "write" : "read"
  if (sub === "repo") return verb === "list" || verb === "ls" ? "read" : verb !== undefined ? "write" : "uncertain"
  if (HELM_READ_VERBS.has(sub)) return "read"
  return HELM_WRITE_VERBS.has(sub) ? "write" : "uncertain"
}

const GH_VALUE_FLAGS = new Set([
  "-R", "--repo", "-L", "--limit", "-S", "--search", "-s", "--state", "-B", "--base", "-H", "--head",
  "-a", "--assignee", "-A", "--author", "-l", "--label", "-m", "--milestone", "-q", "--jq",
  "-t", "--template", "--json", "--hostname", "-b", "--branch", "--workflow",
])
const GH_TOP_READ = new Set(["status", "version", "help", "search"])
const GH_GROUP_READ_VERBS = new Map<string, ReadonlySet<string>>([
  ["pr", new Set(["list", "view", "status", "diff", "checks"])],
  ["issue", new Set(["list", "view", "status"])],
  ["repo", new Set(["list", "view"])],
  ["run", new Set(["list", "view", "watch"])],
  ["workflow", new Set(["list", "view"])],
  ["release", new Set(["list", "view"])],
  ["gist", new Set(["list", "view"])],
  ["auth", new Set(["status", "token"])],
  ["config", new Set(["get", "list"])],
  ["label", new Set(["list"])],
  ["milestone", new Set(["list"])],
  ["project", new Set(["list", "view", "field-list", "item-list"])],
  ["ruleset", new Set(["list", "view", "check"])],
  ["variable", new Set(["list", "get"])],
  ["secret", new Set(["list"])],
  ["ssh-key", new Set(["list"])],
  ["gpg-key", new Set(["list"])],
  ["cache", new Set(["list"])],
  ["extension", new Set(["list", "search"])],
  ["org", new Set(["list"])],
  ["codespace", new Set(["list", "view", "logs", "ports"])],
])
const GH_WRITE_VERBS = new Set([
  "create", "edit", "delete", "close", "reopen", "merge", "comment", "review", "checkout",
  "clone", "fork", "sync", "download", "upload", "rerun", "cancel", "run", "enable", "disable",
  "set", "unset", "login", "logout", "refresh", "setup-git", "switch", "install", "remove",
  "upgrade", "push", "archive", "unarchive", "rename", "ready", "lock", "unlock", "pin", "unpin",
  "transfer", "revert", "update-branch", "add", "deploy-key", "setdefault",
])
const GH_API_MUTATING_FLAGS = new Set(["-f", "--raw-field", "-F", "--field", "--input"])
const GH_API_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const GH_API_WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

function classifyGhApi(rest: readonly string[]): ShellCommandClass {
  let explicitMethod: string | undefined
  let hasBodyFlag = false
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]
    if (arg === "--") break
    if (arg === "-X" || arg === "--method") {
      explicitMethod = rest[i + 1]?.toUpperCase()
      i += 1
      continue
    }
    if (arg.startsWith("--method=")) {
      explicitMethod = arg.slice("--method=".length).toUpperCase()
      continue
    }
    if (arg.startsWith("-X") && arg.length > 2) {
      explicitMethod = arg.slice(2).toUpperCase()
      continue
    }
    if (
      GH_API_MUTATING_FLAGS.has(arg) ||
      arg.startsWith("--raw-field=") ||
      arg.startsWith("--field=") ||
      arg.startsWith("--input=") ||
      (arg.startsWith("-f") && arg.length > 2) ||
      (arg.startsWith("-F") && arg.length > 2)
    ) {
      hasBodyFlag = true
    }
  }
  if (explicitMethod !== undefined) {
    if (GH_API_READ_METHODS.has(explicitMethod)) return "read"
    return GH_API_WRITE_METHODS.has(explicitMethod) ? "write" : "uncertain"
  }
  return hasBodyFlag ? "write" : "read"
}

function classifyGh(args: string[]): ShellCommandClass {
  if (args.some((arg) => HELP_FLAGS.has(arg))) return "read"
  const globalFlags = new Set(["-R", "--repo", "--hostname"])
  let groupIndex = -1
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (globalFlags.has(arg)) {
      i += 1
      continue
    }
    if (arg.startsWith("-")) continue
    groupIndex = i
    break
  }
  if (groupIndex < 0) return "uncertain"
  const group = args[groupIndex]
  const rest = args.slice(groupIndex + 1)
  if (group === "api") return classifyGhApi(rest)
  if (GH_TOP_READ.has(group)) return hasOptionBeforeDoubleDash(rest, new Set(["--web", "-w"])) ? "write" : "read"
  if (group === "browse") return "write"
  const [verb] = extractPositionals(rest, GH_VALUE_FLAGS, 1)
  if (verb === undefined) return "uncertain"
  const readVerbs = GH_GROUP_READ_VERBS.get(group)
  if (!readVerbs) return "uncertain"
  if (readVerbs.has(verb)) {
    const opensBrowser =
      hasOptionBeforeDoubleDash(rest, new Set(["--web"])) ||
      (group !== "run" && hasOptionBeforeDoubleDash(rest, new Set(["-w"])))
    return opensBrowser ? "write" : "read"
  }
  return GH_WRITE_VERBS.has(verb) ? "write" : "uncertain"
}

export const DEVOPS_CLI_CLASSIFIERS: Readonly<Record<string, CommandClassifier>> = {
  docker: classifyDocker,
  podman: classifyDocker,
  kubectl: classifyKubectl,
  helm: classifyHelm,
  gh: classifyGh,
}
