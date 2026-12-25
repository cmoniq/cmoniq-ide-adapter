/**
 * Records what the real bash does with the generated commands of the judgement test.
 *
 * Run it by hand after a change of the signs or the places: `node dist/test/record-bash-answers.js`.
 * The commands run in a bubblewrap sandbox without a home, a network or a program of their own:
 * `touch` is a function that only says that it ran, and the folder of the redirections is missing.
 * `cat` is a function that reads its file to the end: a command in `<(...)` that loses its reader
 * stops at a random point, so the answer would depend on the load of the computer.
 */

import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { availableParallelism } from "node:os"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { BASH_ANSWERS_FILE, fingerprintOf, generateCommands, type BashAnswers } from "./shell-command-mixes.js"

const SANDBOX = [
  "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
  "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--chdir", "/tmp", "--unshare-all", "--die-with-parent",
]

const JUDGE = `
PATH=/nowhere
touch() { echo TOUCHED >&2; exit 0; }
cat() { while IFS= read -r _; do :; done < "$1"; }
while IFS= read -r -d '' command; do
  said=$( (eval "$command") 2>&1 </dev/null )
  case $said in
    *TOUCHED*|*"/nowhere/m: No such file or directory"*) printf w ;;
    *) printf r ;;
  esac
done`

/** Ask bash about many commands; the answers have the order of the commands. */
export async function askBash(commands: readonly string[]): Promise<string> {
  const size = Math.ceil(commands.length / availableParallelism())
  const shares: (readonly string[])[] = []
  for (let start = 0; start < commands.length; start += size) shares.push(commands.slice(start, start + size))
  return (await Promise.all(shares.map(askOneBash))).join("")
}

function askOneBash(commands: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const bash = spawn("bwrap", [...SANDBOX, "bash", "--norc", "--noprofile", "-c", JUDGE], {
      env: { PATH: "/usr/bin", LC_ALL: "C" },
      stdio: ["pipe", "pipe", "ignore"],
    })
    let answers = ""
    bash.stdout.on("data", (chunk) => (answers += chunk))
    bash.on("error", reject)
    bash.on("close", () => {
      if (answers.length === commands.length) resolve(answers)
      else reject(new Error(`bash gave ${answers.length} answers for ${commands.length} commands`))
    })
    bash.stdin.end(commands.map((command) => `${command}\0`).join(""))
  })
}

/** Give every beginning the answers of its own commands. */
function splitByBeginning(answers: string, rows: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  let start = 0
  return Object.fromEntries(
    Object.entries(rows).map(([beginning, commands]) => [beginning, answers.slice(start, (start += commands.length))]),
  )
}

async function record(): Promise<void> {
  const recorded: Record<string, BashAnswers> = {}
  for (const [family, rows] of Object.entries(generateCommands())) {
    const commands = Object.values(rows).flat()
    const answers = await askBash(commands)
    recorded[family] = { fingerprint: fingerprintOf(commands), answers: splitByBeginning(answers, rows) }
    console.log(`${family}: ${commands.length} commands, ${answers.split("w").length - 1} of them write`)
  }
  mkdirSync(dirname(BASH_ANSWERS_FILE), { recursive: true })
  writeFileSync(BASH_ANSWERS_FILE, `${JSON.stringify(recorded, null, 2)}\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await record()
