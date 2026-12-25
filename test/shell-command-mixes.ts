/** The generated shell commands of the judgement test, and the answers that bash gave to them. */

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** A program that changes a file. */
export const WRITE_BY_PROGRAM = "touch m"

/** A redirection to a file in a folder that does not exist. */
export const WRITE_BY_REDIRECTION = ">/nowhere/m"

/** The signs with which a command can hide a write, one family for each part of the shell grammar. */
const SIGNS: Readonly<Record<string, readonly string[]>> = {
  quotes: ['"', "'", "\\", ";", "&", "|", "\n", " ", "a", WRITE_BY_PROGRAM, WRITE_BY_REDIRECTION],
  substitutions: ["$(", ")", "`", '"', "'", "\\", ";", "a", WRITE_BY_PROGRAM],
  comments: [" #", "#", "\n", "\\\n", "'", '"', " <<E", ";", WRITE_BY_PROGRAM],
  ansiQuotes: ["$'", "'", "\\'", "\\", '"', "$", `;${WRITE_BY_PROGRAM};`],
  heredocs: [" <<E", " <<'E'", " <<-E", "\n", "\nE\n", "\n\tE\n", "'", "\\", " #", `$(${WRITE_BY_PROGRAM})`, WRITE_BY_PROGRAM],
  parameters: ['"', "${x:-", "${x#", "}", "'", "\\", "{", `;${WRITE_BY_PROGRAM};`, `$(${WRITE_BY_PROGRAM})`],
  groups: ["(", ")", "((", "))", " <(", " >(", ";", "&", "|", "{ ", " }", WRITE_BY_PROGRAM],
  cases: ["$(", '"', "case a in a)", "(a)", ";;esac", ")", ";", ` ${WRITE_BY_PROGRAM}`],
  arrays: ["\nx=(", ")", " ", "a", "'", " #", "\n", ";", `$(${WRITE_BY_PROGRAM})`, WRITE_BY_PROGRAM],
  arithmetic: [" $((", "\n((", "))", ")", "1", "<<", "#", "'", "\n", `$(${WRITE_BY_PROGRAM})`, WRITE_BY_PROGRAM],
}

/** The places where the shell runs a command; `X` stands for the command. */
export const JUDGED_PLACES: readonly string[] = [
  "X", "echo a; X", "echo a && X", "echo a & X", "echo a | X", "echo a\nX", "echo a \\\n; X",
  "(X)", "((echo a); X)", "{ X; }", "! X",
  "if X; then echo a; fi", "if true; then X; fi", "if false; then echo a; else X; fi",
  "if (X) then echo a; fi", "if (true) then X; fi",
  "while X; do break; done", "until X; do break; done", "for i in a b; do X; done", "for i in $(X); do echo a; done",
  "echo $(X)", 'echo "$(X)"', "echo `X`", 'echo "`X`"', "echo ${a:-$(X)}", 'echo "${a:-$(X)}"', 'echo "${a%\'"\'}"; X',
  "echo $((1 + $(X; echo 1)))", "a=$(X)", "a=(b $(X))", "[[ -n $(X) ]]", "cat <(X)",
  "true <<E\n$(X)\nE", "true <<'E'\nit's\nE\nX", "echo a # it's\nX # that's",
]

/** The places whose grammar the check does not know: every command there counts as a write. */
export const UNJUDGED_PLACES: readonly string[] = [
  "case a in a) X;; esac", "case a in b) ;; *) X;; esac", 'echo "$(case a in a) X;; esac)"', "f() { X; }; f",
]

/** Put a command into the place that `X` keeps for it. */
export function placeInto(place: string, command: string): string {
  return place.replace("X", () => command)
}

/** Every mix of up to `longest` signs that holds a write, behind a command that reads; by the first sign. */
function mixesOf(signs: readonly string[], longest: number): Record<string, string[]> {
  const endings = [""]
  let last = endings
  for (let length = 2; length <= longest; length++) {
    last = last.flatMap((ending) => signs.map((sign) => ending + sign))
    endings.push(...last)
  }
  const holdsWrite = (mix: string) => mix.includes(WRITE_BY_PROGRAM) || mix.includes(WRITE_BY_REDIRECTION)
  const mixesFrom = (first: string) => endings.map((ending) => first + ending).filter(holdsWrite)
  return Object.fromEntries(signs.map((first) => [first, mixesFrom(first).map((mix) => `echo a${mix}`)]))
}

/**
 * The commands of the test by family and beginning: the mixes of the signs by their first sign, and a
 * write in every place inside every place by the outer place.
 */
export function generateCommands(longest = 3): Record<string, Record<string, string[]>> {
  const families = Object.fromEntries(Object.entries(SIGNS).map(([family, signs]) => [family, mixesOf(signs, longest)]))
  const places = [...JUDGED_PLACES, ...UNJUDGED_PLACES]
  const writes = [WRITE_BY_PROGRAM, `echo b ${WRITE_BY_REDIRECTION}`]
  const writesInside = (outer: string) => writes.flatMap((write) => places.map((inner) => placeInto(outer, placeInto(inner, write))))
  families["places"] = Object.fromEntries(places.map((outer) => [outer, writesInside(outer)]))
  return families
}

/** What bash did with the commands of one family. */
export interface BashAnswers {
  /** The commands the answers belong to. */
  readonly fingerprint: string
  /** By beginning, one sign for each command in the order of the commands: `w` for a write, `r` for a read. */
  readonly answers: Readonly<Record<string, string>>
}

/** The file with the answers; it lies in the source tree, the compiled test runs in `dist/test`. */
export const BASH_ANSWERS_FILE = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "test", "payloads", "bash", "answers.json")

/** The answers of bash, as `record-bash-answers` wrote them. */
export function readBashAnswers(): Record<string, BashAnswers> {
  return JSON.parse(readFileSync(BASH_ANSWERS_FILE, "utf8")) as Record<string, BashAnswers>
}

export function fingerprintOf(commands: readonly string[]): string {
  return createHash("sha256").update(commands.join("\0")).digest("hex").slice(0, 16)
}
