import assert from "node:assert/strict"
import { test } from "node:test"
import {
  HEREDOC_WORD,
  innerCommands,
  isShellTool,
  isWritingTool,
  readShellText,
  shellCommandWrites,
  SUBSTITUTION_WORD,
  type ShellText,
} from "../src/index.js"
import {
  fingerprintOf,
  generateCommands,
  JUDGED_PLACES,
  placeInto,
  readBashAnswers,
  UNJUDGED_PLACES,
} from "./shell-command-mixes.js"

test("the check misses no generated command that writes in the real bash", () => {
  const recorded = readBashAnswers()
  const missed: string[] = []
  let writes = 0
  for (const [family, rows] of Object.entries(generateCommands())) {
    const known = recorded[family]
    assert.equal(known?.fingerprint, fingerprintOf(Object.values(rows).flat()), `the commands of ${family} changed: record the answers of bash again`)
    for (const [beginning, commands] of Object.entries(rows)) {
      const answers = known.answers[beginning] ?? ""
      assert.equal(answers.length, commands.length, `${family} needs one answer for each command that begins with ${JSON.stringify(beginning)}`)
      commands.forEach((command, i) => {
        if (answers[i] !== "w") return
        writes += 1
        if (!shellCommandWrites(command)) missed.push(command)
      })
    }
  }
  assert.ok(writes > 3000, `bash found only ${writes} writes`)
  assert.deepEqual(missed, [])
})

test("a command that only reads stays a read in every place the check knows", () => {
  const readIn = (places: readonly string[]) => places.filter((place) => !shellCommandWrites(placeInto(place, "echo b")))
  assert.deepEqual(readIn(JUDGED_PLACES), JUDGED_PLACES)
  assert.deepEqual(readIn(UNJUDGED_PLACES), [], "the check has to learn the grammar before such a place counts as a read")
})

test("a command counts by what the shell reads, not by its signs", () => {
  const reads = [
    'grep "a > b" notes.txt',
    'echo "rm x"; ls',
    "while read -r file; do echo $file; done < list.txt",
    "for file in *.md; do [ -f $file ] && wc -l $file; done",
    "if [ -f package.json ]; then cat package.json; fi",
    "x=(rm mv); echo ${x[0]}",
    'line="${line%\'"\'}"; echo "$line"',
    "ls > /dev/null 2>&1",
    "cat <<E\n$(git rev-parse HEAD)\nE",
    "git log --format='%h > %s'",
    "env -S \"echo hi\"",
    "git -c core.pager=cat log --oneline -3",
    "git -c user.name=Developer status",
  ]
  const writes = [
    "echo done>status.txt",
    'echo "say \\"hi\\"" ; rm x',
    "while touch marker; do echo a; done",
    "cat < in.txt >| out.txt",
    "cat <> made.txt",
    "ls &> log.txt",
    "git -C a\\ status commit",
    "cat <<E\n$(rm x)\nE",
    "diff <(ls a) <(rm b)",
    'echo "a',
    "unknown-program",
    "env -S \"rm x\"",
    "env --split-string=\"rm x\"",
    "git -c core.fsmonitor=myhook status",
    "git --config-env=core.fsmonitor=FSM status",
  ]
  assert.deepEqual(reads.filter((command) => shellCommandWrites(command)), [], "expected reads")
  assert.deepEqual(writes.filter((command) => !shellCommandWrites(command)), [], "expected writes")
})

test("a command in the text of `env -S` and a program in a setting of `git -c` count as writes", () => {
  // The text of `env -S` holds the command that runs; the check reads it as a shell reads it.
  assert.equal(shellCommandWrites('env -S "rm x"'), true)
  assert.equal(shellCommandWrites('env -S "echo hi"'), false)
  assert.equal(shellCommandWrites('env -S "unknown-program"'), true)
  // A setting of git that names a program runs that program; only a program the check knows reads.
  assert.equal(shellCommandWrites("git -c core.fsmonitor=myhook status"), true)
  assert.equal(shellCommandWrites("git -c core.pager=cat log --oneline -3"), false)
  assert.equal(shellCommandWrites("git -c user.name=Developer status"), false)
  assert.equal(shellCommandWrites("git --config-env=core.fsmonitor=FSM status"), true)
  // The environment of the command sets a setting of git the same way.
  assert.equal(shellCommandWrites("GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=myhook git status"), true)
  assert.equal(shellCommandWrites("GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0=cat git log"), false)
  assert.equal(shellCommandWrites("GIT_CONFIG_KEY_0=user.name GIT_CONFIG_VALUE_0=Developer git status"), false)
})

test("the place of a command in a list does not change its answer", () => {
  const commands = Array.from({ length: 60 }, (_, i) => `echo ${i}`).join("; ")
  assert.equal(shellCommandWrites(`${commands}; env -S "echo hi"`), false)
  assert.equal(shellCommandWrites(`${commands}; env -S "rm x"`), true)
})

test("the caller names commands that never count, wherever the shell runs them", () => {
  const isOwn = (commands: readonly string[]) => commands.length > 0 && commands.every((command) => command.startsWith("own-tool save"))
  assert.equal(shellCommandWrites("own-tool save"), true)
  for (const command of ["own-tool save", "echo $(own-tool save)", 'own-tool save "$(cat x)"', "if own-tool save; then own-tool save b; fi"]) {
    assert.equal(shellCommandWrites(command, isOwn), false, command)
  }
  for (const command of ["echo $(own-tool save); rm x", 'own-tool save "$(rm x)"', "own-tool save <<E\n$(rm x)\nE"]) {
    assert.equal(shellCommandWrites(command, isOwn), true, command)
  }
})

test("the text of a command holds one word for each substitution and each heredoc in it", () => {
  const countOf = (word: string, text: string) => text.split(word).length - 1
  const check = (read: ShellText, command: string) => {
    assert.equal(countOf(SUBSTITUTION_WORD, read.text), read.inner.length, command)
    assert.equal(countOf(HEREDOC_WORD, read.text), read.heredocs.length, command)
    innerCommands(read).forEach((inner) => check(inner, command))
  }
  const own = `echo ${SUBSTITUTION_WORD} "$(a)" <<< ${HEREDOC_WORD}; x=(b <<E)\nE`
  const generated = Object.values(generateCommands()).flatMap((rows) => Object.values(rows).flat())
  for (const command of [own, ...generated]) {
    const read = readShellText(command)
    if (read) check(read, command)
  }
})

test("a command nested too deeply counts as a write and ends no program", () => {
  for (const opener of ["$(", "$((", "${x:-", '"${x:-', "("]) assert.equal(shellCommandWrites(`echo ${opener.repeat(20_000)}`), true, opener)
})

test("wsl invocations unwrap read-only bash -ic/-lc and direct reads while failing closed on writes and expansions", () => {
  const reads = [
    "wsl bash -ic 'git log --oneline -3'",
    "wsl bash -lc 'cd /repo && git diff --stat'",
    "wsl.exe -d Ubuntu -u operator --cd /repo bash -ilc 'git status'",
    "wsl --distribution=Ubuntu -- bash --login -c 'journalctl --user -n 10 --no-pager'",
    'wsl bash -ic "cd \\$HOME/repo && git log -n 2"',
    "wsl -e git status",
    "wsl git log --oneline -3",
    "wsl --help",
  ]
  const writes = [
    "wsl",
    "wsl -d Ubuntu",
    "wsl --shutdown",
    "wsl --terminate Ubuntu",
    "wsl bash",
    "wsl bash script.sh",
    "wsl bash --rcfile evil.sh -ic 'git log'",
    "wsl bash -ic 'rm -rf /tmp/x'",
    "wsl bash -lc 'cd /repo && git commit -m x'",
    "wsl bash -ic 'echo hi > out.txt'",
    "wsl bash -ic 'git log' > out.txt",
    'wsl bash -ic "git log $REV"',
    'wsl bash -ic "echo \\$(rm x)"',
    'wsl bash -ic "cd \\\\$HOME && git log"',
    "wsl bash -ic 'git log' extra",
    "wsl git status '; rm x'",
    "wsl -e rm -rf /tmp/x",
    "wsl rm -rf /tmp/x",
  ]
  assert.deepEqual(reads.filter((command) => shellCommandWrites(command)), [], "expected wsl reads")
  assert.deepEqual(writes.filter((command) => !shellCommandWrites(command)), [], "expected wsl writes")
})

test("the spelling of an IDE does not matter for the name of a tool", () => {
  for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit", "apply-patch", "write_to_file"]) assert.equal(isWritingTool(tool), true, tool)
  for (const tool of ["Bash", "shell", "run_command"]) assert.equal(isShellTool(tool), true, tool)
  for (const tool of ["Read", "grep", "", undefined]) assert.equal(isWritingTool(tool) || isShellTool(tool), false, String(tool))
})
